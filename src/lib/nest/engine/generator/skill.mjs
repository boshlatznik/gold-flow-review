// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// A model's skill: what calibration.mjs learned from the model's own answers, checked against die makers' files.
// Used whenever that model answers a photo (photo.mjs): the skill's notes go into its prompt, and its constant size
// miss is corrected on its numbers. Light on purpose (no PDF or geometry imports): it runs on every photo.
//
// The numbers are corrected here, by the system, rather than by asking the model to correct itself: the bench then
// keeps measuring the model's own (raw) numbers, so the correction is re-learned from a steady measure each time.
// The notes are about recognition only (styles it confuses, "none" against a known style, L and W swapped).
export const SIZE_KEYS = ['L', 'W', 'D'];

const r1 = (v) => Math.round(v * 10) / 10;

/** one size corrected by the skill (the value itself when the skill has no correction for it) */
export function correctSize(skill, key, v) {
  const s = skill?.size;
  if (!s || !(+v > 0) || !SIZE_KEYS.includes(key)) return v;
  if (s.kind === 'scale' && s.factor > 0) return r1(v / s.factor);
  if (s.kind === 'perKey' && s.factors?.[key] > 0) return r1(v / s.factors[key]);
  if (s.kind === 'offset' && Number.isFinite(s.offsets?.[key])) return r1(v - s.offsets[key]);
  return v;
}

/**
 * An answer (photo.mjs readSuggestion) with the skill's size correction. Only a recognised style's sizes are
 * corrected (they build the die; the correction was learned on them). The model's own numbers stay in `raw`, and
 * `corrected` lists [{ key, from, to }].
 */
export function applySkill(answer, skill) {
  // (sizes read off the photo's outline are not the model's numbers: nothing of its own to correct)
  if (!skill?.size || !answer?.known || answer.sizesFrom === 'outline') return answer;
  const out = { ...answer }, raw = {}, corrected = [];
  for (const k of SIZE_KEYS) {
    const v = answer[k], c = correctSize(skill, k, v);
    raw[k] = v;
    if (c !== v) { out[k] = c; corrected.push({ key: k, from: v, to: c }); }
  }
  return corrected.length ? { ...out, raw, corrected, skillOf: { model: skill.model, learnedAt: skill.learnedAt } } : answer;
}

/** the skill's notes for the model's prompt ('' when it has none) */
export function skillPrompt(skill) {
  const notes = (skill?.notes || []).map((n) => String(n || '').trim()).filter(Boolean);
  if (!notes.length) return '';
  return `\n\nNotes for you from earlier checks of your own answers against the die makers' files (${skill.cases || '?'} blanks):\n${notes.map((n) => `- ${n}`).join('\n')}`;
}
