// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Photo answers checked against the die maker's file, and what each model learns from it: its skill (skill.mjs).
//
// The order is fixed (owner, 20.10.2026): every model first answers from the photos alone, and the answers are kept as
// they came (with their time); only then is the die maker's file (PDF / CF2) opened, and it gives the truth (truth.mjs).
// Nothing is scored without that file.
//
// One answer (scoreAnswer): STYLE_POINTS for the right style ("none" when the die is none of the styles), and up to
// CLOSE_POINTS for how close it came to the die maker's die: for a style, by its sizes against the sizes that rebuild
// the die (truth.mjs; a mean error of SIZE_PCT or more gets none); for a blank that is none of the styles, by the die
// built from the model's description of it - half for its overall size (SIZE_PCT), half for the mean distance
// between the two dies (CLOSE_MM). A wrong style scores 0. The winner (rankModels): the highest mean score; within
// TIE points, the faster model.
// What each model keeps missing (learnSkill): a constant size miss (corrected by the system), the styles it confuses
// (with the parts the winner listed for that blank), "none" against a known style, L and W swapped; and how stable
// between repeats, how sure and how fast it is (for fewer repeats and shorter waits).
import { STYLES, generateUnit } from './index.mjs';
import { deviation } from './truth.mjs';
import { SIZE_KEYS, correctSize } from './skill.mjs';

export const STYLE_POINTS = 70;
export const CLOSE_POINTS = 30;
/** a mean size error of this share (or more) gets no closeness points */
export const SIZE_PCT = 0.1;
/** mm: a described blank's die this far (mean distance) from the die maker's gets no points for its shape */
export const CLOSE_MM = 3;
/** points: within this the faster model wins */
export const TIE = 2;
/** a constant size miss is learned only from this many blanks (each, held out in turn, must be predicted better) */
export const MIN_CASES = 3;

const rd = (v, d) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (a, q) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))] : null);
const pct = (v, sign = true) => `${sign && v > 0 ? '+' : ''}${rd(v * 100, 1)}%`;

/** the style an answer names: the recognised style, or 'none' */
export const saidStyle = (a) => (a && a.known && a.style ? a.style : 'none');
const styleName = (id) => (id === 'none' ? '"none" (none of the styles)' : `${id}${STYLES[id]?.name ? ` (${STYLES[id].name})` : ''}`);

/** the die an answer builds: the recognised style with the answer's sizes, or the blank the model described; null if none */
export function answerUnit(a) {
  try {
    if (a?.known && STYLES[a.style]) {
      const p = {};
      for (const k of [...SIZE_KEYS, 'caliper']) if (+a[k] > 0) p[k] = +a[k];
      return generateUnit(a.style, p);
    }
    if (a?.blank) return generateUnit('photoBlank', { description: a.blank });
  } catch { /* a die that cannot be built: no closeness */ }
  return null;
}

/** mean distance (mm) between a unit and the die maker's die (truth.mjs loadDie), in the best of the 8 orientations */
export function dieDistance(die, unit) {
  if (!unit) return null;
  let best = Infinity;
  for (let k = 0; k < 8; k++) best = Math.min(best, deviation(die.ref, unit, k));
  return rd(best, 3);
}

/**
 * One answer against the truth (dieTruth) and the die maker's die (loadDie) - both required: no check without the file.
 * answer: photo.mjs readSuggestion (+ ms), or { error }.
 * Returns { said, styleOk, score, dieMean, sizes: { L: { truth, said, mm, pct } }, sizeErr, overall, ms, error }:
 * sizes only when the style is right; overall = the answer's die against the die maker's (sorted sides).
 */
export function scoreAnswer(answer, truth, die) {
  if (!truth || !die?.ref) throw new Error('אין בדיקה בלי קובץ הסכין: חסר קובץ PDF / CF2 של יצרן הסכינים');
  const ms = Number.isFinite(+answer?.ms) && answer?.ms != null ? +answer.ms : null;
  if (!answer || answer.error) return { said: '', styleOk: false, score: 0, dieMean: null, sizes: {}, sizeErr: null, overall: null, ms, error: String(answer?.error || 'אין תשובה') };
  const said = saidStyle(answer);
  const styleOk = said === truth.style;
  const sizes = {};
  if (styleOk && truth.params) {
    for (const k of SIZE_KEYS) {
      const t = +truth.params[k], v = +answer[k];
      if (t > 0 && v > 0) sizes[k] = { truth: t, said: v, mm: rd(v - t, 2), pct: rd((v - t) / t, 4) };
    }
  }
  const errs = Object.values(sizes).map((s) => Math.abs(s.pct));
  const unit = answerUnit(answer);
  const dieMean = dieDistance(die, unit);
  let overall = null;
  if (unit) {
    const a = [unit.bbox.w, unit.bbox.h].sort((x, y) => x - y), t = [...truth.size].sort((x, y) => x - y);
    overall = { truth: t.map((v) => rd(v, 1)), said: a.map((v) => rd(v, 1)), pct: rd(mean([0, 1].map((i) => Math.abs(a[i] - t[i]) / t[i])), 4) };
  }
  let close = 0;
  if (styleOk && errs.length) close = Math.max(0, 1 - mean(errs) / SIZE_PCT);
  else if (styleOk && dieMean != null) close = 0.5 * Math.max(0, 1 - overall.pct / SIZE_PCT) + 0.5 * Math.max(0, 1 - dieMean / CLOSE_MM);
  return {
    said, styleOk, score: styleOk ? rd(STYLE_POINTS + CLOSE_POINTS * close, 1) : 0, dieMean, sizes,
    sizeErr: errs.length ? rd(mean(errs), 4) : null, overall, ms, error: '',
  };
}

/** a model's tries ([{ case, score: scoreAnswer() }]) -> its line in the comparison */
export function summarizeModel(model, tries) {
  const s = tries.map((t) => t.score).filter(Boolean);
  const ok = s.filter((x) => !x.error);
  const ms = ok.map((x) => x.ms).filter((v) => v > 0);
  return {
    model, tries: s.length, cases: new Set(tries.map((t) => t.case)).size,
    score: rd(mean(s.map((x) => x.score)) ?? 0, 1),
    styleOk: s.filter((x) => x.styleOk).length,
    dieMean: rd(mean(ok.filter((x) => x.styleOk && x.dieMean != null).map((x) => x.dieMean)), 3),
    sizeErr: rd(mean(ok.filter((x) => x.sizeErr != null).map((x) => x.sizeErr)), 4),
    avgMs: Math.round(mean(ms) ?? 0), medianMs: Math.round(median(ms) ?? 0),
    errors: s.length - ok.length,
  };
}

/** the comparison's order: the highest score first; within TIE points the faster one */
export function rankModels(lines) {
  return [...lines].sort((a, b) => (Math.abs(a.score - b.score) < TIE ? (a.avgMs || Infinity) - (b.avgMs || Infinity) : b.score - a.score));
}

/* ---- the constant size miss ---- */

// per blank: the model's own (raw) sizes, averaged over its repeats, where it named the right style
function sizeCases(tries, truths) {
  const by = new Map();
  for (const t of tries) {
    const tr = truths[t.case];
    if (!tr?.params || t.answer?.error || saidStyle(t.answer) !== tr.style) continue;
    const m = by.get(t.case) || {};
    for (const k of SIZE_KEYS) {
      const tv = +tr.params[k], v = +(t.answer.raw?.[k] ?? t.answer[k]);
      if (tv > 0 && v > 0) (m[k] ||= { truth: tv, said: [] }).said.push(v);
    }
    by.set(t.case, m);
  }
  return [...by].map(([c, m]) => ({ case: c, pairs: Object.entries(m).map(([key, x]) => ({ key, truth: x.truth, said: mean(x.said) })) }))
    .filter((c) => c.pairs.length);
}

const ratio = (p) => p.said / p.truth;
const SIZE_FITS = {
  scale: (cases) => ({ kind: 'scale', factor: rd(median(cases.flatMap((c) => c.pairs.map(ratio))), 4) }),
  perKey: (cases) => {
    const all = cases.flatMap((c) => c.pairs), g = median(all.map(ratio)), factors = {};
    for (const k of SIZE_KEYS) {
      const r = all.filter((p) => p.key === k).map(ratio);
      if (r.length) factors[k] = rd(r.length >= 2 ? median(r) : g, 4);
    }
    return { kind: 'perKey', factors };
  },
  offset: (cases) => {
    const all = cases.flatMap((c) => c.pairs), offsets = {};
    for (const k of SIZE_KEYS) {
      const d = all.filter((p) => p.key === k).map((p) => p.said - p.truth);
      if (d.length) offsets[k] = rd(d.length >= 2 ? median(d) : 0, 2);
    }
    return { kind: 'offset', offsets };
  },
};
const relErr = (size, p) => Math.abs(correctSize({ size }, p.key, p.said) - p.truth) / p.truth;

/**
 * The model's constant size miss, from blanks [{ case, pairs: [{ key, truth, said }] }]: a factor for all sizes
 * (scale), one per size (perKey) or mm per size (offset), whichever predicts each blank best from the other blanks
 * (leave one out). Kept only when it clearly helps: a quarter less error and at least half a percent; otherwise
 * kind 'none'. before / after: the mean size error (share) without and with the correction (after = held out).
 */
export function learnSize(cases) {
  const pairs = cases.flatMap((c) => c.pairs);
  const before = pairs.length ? mean(pairs.map((p) => relErr({ kind: 'none' }, p))) : null;
  const none = { kind: 'none', n: cases.length, before: rd(before, 4), after: rd(before, 4) };
  if (cases.length < MIN_CASES) return none;
  // the simplest first: one factor; one per size, or mm per size, only when clearly better (a tenth less error, and
  // at least 0.2%: not the 0.1 mm rounding)
  let best = { kind: 'none', err: before };
  for (const kind of Object.keys(SIZE_FITS)) {
    const err = mean(cases.flatMap((c) => {
      const s = SIZE_FITS[kind](cases.filter((o) => o !== c));
      return c.pairs.map((p) => relErr(s, p));
    }));
    if (err < best.err - (best.kind === 'none' ? 1e-9 : Math.max(0.002, 0.1 * best.err))) best = { kind, err };
  }
  if (best.kind === 'none' || before - best.err < Math.max(0.005, 0.25 * before)) return none;
  return { ...SIZE_FITS[best.kind](cases), n: cases.length, before: rd(before, 4), after: rd(best.err, 4) };
}

function sizeText(size) {
  if (size.kind === 'scale') return `${pct(size.factor - 1)} בכל המידות`;
  if (size.kind === 'perKey') return Object.entries(size.factors).map(([k, f]) => `${k} ${pct(f - 1)}`).join(', ');
  if (size.kind === 'offset') return Object.entries(size.offsets).map(([k, o]) => `${k} ${o > 0 ? '+' : ''}${o} מ״מ`).join(', ');
  return '';
}

/* ---- the skill ---- */

/**
 * A model's skill from its tries on the bench and the truths ({ case: dieTruth() }). A try: { case, ms, answer (as it
 * came; `raw` keeps the model's own numbers when a skill corrected them), score: scoreAnswer() }.
 * winner / winnerTries: the comparison's winner and its tries (its parts list is the cue for a blank this model got
 * wrong). Returns { model, learnedAt, size (the correction), notes (for its prompt), summary (Hebrew), and the
 * numbers behind them: style, stability, time, confidence, byStyle, vsWinner, repeats, timeoutMs }.
 */
export function learnSkill(model, tries, { truths, winner = '', winnerTries = [], now = new Date() } = {}) {
  const line = summarizeModel(model, tries);
  const done = tries.filter((t) => t.answer && !t.answer.error && truths[t.case]);
  const size = learnSize(sizeCases(done, truths));

  // styles: confusions, "none" against a known style, L / W swapped
  const conf = new Map();
  let falseKnown = 0, ofNone = 0, falseNone = 0, ofKnown = 0, swapped = 0;
  for (const t of done) {
    const tr = truths[t.case], said = saidStyle(t.answer);
    if (tr.style === 'none') { ofNone++; if (said !== 'none') falseKnown++; } else { ofKnown++; if (said === 'none') falseNone++; }
    if (said !== tr.style) {
      const key = `${tr.style}>${said}`, c = conf.get(key) || { truth: tr.style, said, n: 0, cases: [] };
      c.n++;
      if (!c.cases.includes(t.case)) c.cases.push(t.case);
      conf.set(key, c);
    } else if (tr.params?.L > 0 && tr.params?.W > 0) {
      const { L, W } = tr.params, a = t.answer.raw || t.answer;
      if (Math.abs(L - W) / Math.max(L, W) > 0.05 && Math.abs(a.L - W) / W < 0.04 && Math.abs(a.W - L) / L < 0.04) swapped++;
    }
  }
  const confusions = [...conf.values()].sort((a, b) => b.n - a.n);
  const cue = (c) => {
    const w = winnerTries.find((t) => t.case === c && t.score?.styleOk && (t.answer?.features || []).length);
    return w ? w.answer.features.slice(0, 8).map((f) => String(f).trim()).filter(Boolean).join('; ') : '';
  };

  // stability between repeats of the same blank
  const byCase = new Map();
  for (const t of done) { if (!byCase.has(t.case)) byCase.set(t.case, []); byCase.get(t.case).push(t); }
  let repeated = 0, stable = 0, flips = 0;
  const spreads = [];
  for (const list of byCase.values()) {
    if (list.length < 2) continue;
    repeated++;
    if (new Set(list.map((t) => saidStyle(t.answer))).size > 1) { flips++; continue; }
    let worst = 0;
    for (const k of SIZE_KEYS) {
      const v = list.map((t) => +(t.answer.raw || t.answer)[k]).filter((x) => x > 0);
      if (v.length >= 2) worst = Math.max(worst, (Math.max(...v) - Math.min(...v)) / mean(v));
    }
    spreads.push(worst);
    if (worst <= 0.01) stable++;
  }

  // time, confidence, per style
  const ms = done.map((t) => +t.ms).filter((v) => v > 0);
  const p90 = quantile(ms, 0.9);
  const confidence = {};
  for (const t of done) { const c = (confidence[t.answer.confidence || '?'] ||= { n: 0, ok: 0 }); c.n++; if (t.score?.styleOk) c.ok++; }
  const byStyle = {};
  for (const t of done) {
    const b = (byStyle[truths[t.case].style] ||= { n: 0, ok: 0, dm: [] });
    b.n++;
    if (t.score?.styleOk) { b.ok++; if (t.score.dieMean != null) b.dm.push(t.score.dieMean); }
  }
  for (const b of Object.values(byStyle)) { b.dieMean = rd(mean(b.dm), 3); delete b.dm; }
  const repeats = repeated >= 3 && stable / repeated >= 0.9 ? 1 : 2;
  const timeoutMs = p90 ? Math.min(80_000, Math.max(20_000, Math.ceil((p90 * 1.5) / 1000) * 1000)) : null;
  const w = winner && winner !== model && winnerTries.length ? summarizeModel(winner, winnerTries) : null;
  const vsWinner = w ? { winner, score: rd(line.score - w.score, 1), time: w.avgMs ? rd(line.avgMs / w.avgMs, 2) : null } : null;

  // notes for the model's prompt: recognition only (the numbers are corrected by the system)
  const notes = [];
  for (const c of confusions.slice(0, 3)) {
    const what = c.truth === 'none'
      ? `A blank that is none of the styles was answered as ${styleName(c.said)}`
      : `A blank that is ${styleName(c.truth)} was answered as ${styleName(c.said)}`;
    const parts = cue(c.cases[0]);
    notes.push(`${what}${c.n > 1 ? ` (${c.n} times)` : ''}, by the die maker's file.${parts ? ` The model that got it right listed its parts: ${parts}.` : ''}`);
  }
  if (falseKnown >= 2 && falseKnown / ofNone >= 0.5) notes.push(`You named a style in ${falseKnown} of ${ofNone} answers on blanks that are none of the styles: when any part of the blank is not a part of the style, the answer is "none".`);
  if (falseNone >= 2 && falseNone / ofKnown >= 0.5) notes.push(`You answered "none" in ${falseNone} of ${ofKnown} answers on blanks that are one of the styles: compare the blank's parts with each style's construction before answering "none".`);
  if (swapped >= 2) notes.push(`You swapped L and W ${swapped} times: take each size where the style's rule under "Dimensions to report" says.`);

  // the same in Hebrew, for the screen and the report
  const summary = [
    `ציון ${line.score} · סגנון נכון ${line.styleOk}/${line.tries}${line.dieMean != null ? ` · מרחק ממוצע מקובץ הסכין ${line.dieMean} מ״מ` : ''} · זמן חציוני ${rd(line.medianMs / 1000, 1)} ש׳${line.errors ? ` · ${line.errors} שגיאות` : ''}`,
    size.kind !== 'none'
      ? `החטאה קבועה במידות: ${sizeText(size)} (${size.n} קופסאות) — המערכת מתקנת את המספרים שלו; סטייה ${pct(size.before, false)} ← ${pct(size.after, false)} אחרי התיקון`
      : size.n < MIN_CASES
        ? `מידות: ${size.n} קופסאות עם סגנון נכון — צריך לפחות ${MIN_CASES} כדי ללמוד החטאה קבועה${size.before != null ? ` (סטייה ממוצעת ${pct(size.before, false)})` : ''}`
        : `מידות: אין החטאה קבועה (סטייה ממוצעת ${pct(size.before, false)})`,
    ...confusions.slice(0, 3).map((c) => `מתבלבל: ${c.truth === 'none' ? 'לא אחד הסגנונות' : c.truth} ← ענה ${c.said === 'none' ? 'לא זוהה' : c.said} (${c.n})`),
    ...(swapped >= 2 ? [`החליף בין L ל-W ${swapped} פעמים`] : []),
    ...(repeated ? [`יציבות בין חזרות: ${stable}/${repeated} זהות${flips ? `, ${flips} החליפו סגנון` : ''} — ${repeats === 1 ? 'מספיקה חזרה אחת (חוסך זמן)' : 'נשארות 2 חזרות'}`] : []),
    ...(confidence.high?.n ? [`כשענה "בטוח" (high): צדק ${confidence.high.ok}/${confidence.high.n}`] : []),
    ...(timeoutMs ? [`זמן המתנה מומלץ: ${timeoutMs / 1000} ש׳ (90% מהתשובות עד ${rd(p90 / 1000, 1)} ש׳)`] : []),
    ...(vsWinner ? [`מול המנצח ${winner}: ${vsWinner.score > 0 ? '+' : ''}${vsWinner.score} נקודות${vsWinner.time ? `, זמן ×${vsWinner.time}` : ''}`] : []),
  ];

  return {
    model, learnedAt: now.toISOString(), cases: byCase.size, tries: tries.length, winner: winner || null,
    line, size, notes, summary,
    style: { confusions, falseKnown: { n: falseKnown, of: ofNone }, falseNone: { n: falseNone, of: ofKnown }, swapped },
    stability: { repeated, stable, flips, spread: rd(mean(spreads), 4) },
    time: { medianMs: line.medianMs, p90Ms: p90 == null ? null : Math.round(p90), errors: line.errors },
    confidence, byStyle, vsWinner, repeats, timeoutMs,
  };
}

/**
 * The whole bench after the die makers' files: every try scored (in place: try.score), the models ranked, the
 * winner, and every model's skill. tries: [{ case, model, ms, answer }]; truths / dies: { case: dieTruth() / loadDie() }.
 * A try whose blank has no die maker's file is refused (no check without the file).
 */
export function checkBench(tries, truths, dies, { now = new Date() } = {}) {
  const missing = [...new Set(tries.map((t) => t.case).filter((c) => !truths[c] || !dies[c]))];
  if (missing.length) throw new Error(`אין בדיקה בלי קובץ הסכין: חסר קובץ PDF / CF2 ל-${missing.join(', ')}`);
  for (const t of tries) t.score = scoreAnswer(t.answer ? { ...t.answer, ms: t.ms } : null, truths[t.case], dies[t.case]);
  const models = [...new Set(tries.map((t) => t.model))];
  const lines = rankModels(models.map((m) => summarizeModel(m, tries.filter((t) => t.model === m))));
  const winner = lines[0]?.model || '';
  const winnerTries = tries.filter((t) => t.model === winner);
  const skills = Object.fromEntries(models.map((m) => [m, learnSkill(m, tries.filter((t) => t.model === m), { truths, winner, winnerTries, now })]));
  return { lines, winner, skills };
}
