// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Die-line (one-up) generator: builds a unit from box dimensions and wraps it as a job with the same
// shape analyze() returns, so runLayout / PDF / CF2 work unchanged.
import { STYLES } from './styles.mjs';
import { blankName } from './blank.mjs';
import { photoHolesOn, ownCuts, holesInWords } from './holes.mjs';
import { MATERIALS, materialOf } from './materials.mjs';
import { roundedRing, line } from './contour.mjs';
import { polygonArea, polygonBBox, pathLength, IDENTITY } from '../geom.mjs';

export { STYLES };

// Style catalog for the UI / API (no functions)
export function styleList() {
  // template: made from a die maker's die; a screen should start it at its own (the die maker's) sizes rather than
  // carry over the previous style's
  return Object.entries(STYLES).filter(([, s]) => !s.hidden).map(([id, s]) => ({
    id, name: s.name, ref: s.ref, desc: s.desc, template: !!s.template, materials: s.materials || ['duplex'], lid: !!s.lid,
    params: s.params.map(({ key, label, unit, def, auto, min, max, step, main, hint, type, options }) => ({ key, label, unit, def, auto: auto || false, min, max, step, main: !!main, hint, ...(type ? { type } : {}), ...(options ? { options } : {}) })),
  }));
}

export function validate(style, p) {
  const s = STYLES[style];
  if (!s) throw new Error(`סגנון לא מוכר: ${style}`);
  for (const d of s.params) {
    const v = p[d.key];
    if (d.type === 'json') { if (!v || typeof v !== 'object') throw new Error(`חסר ערך: ${d.label}`); continue; }
    if (d.type === 'choice') { if (v != null && v !== '' && !d.options.some((o) => o.value === v)) throw new Error(`ערך לא תקין: ${d.label}`); continue; }
    if (v === '' || v == null) { if (d.def == null && !d.auto) throw new Error(`חסר ערך: ${d.label}`); continue; }
    if (!Number.isFinite(+v)) throw new Error(`ערך לא תקין: ${d.label}`);
    if (d.min != null && +v < d.min) throw new Error(`${d.label}: מינימום ${d.min}`);
    if (d.max != null && +v > d.max) throw new Error(`${d.label}: מקסימום ${d.max}`);
  }
}

/**
 * Builds the unit. params: { L, W, D, caliper, allow?, ...style options } (mm).
 * Returns the type object used by the nesting engine plus dims / warnings / resolved params.
 */
export function generateUnit(style, params = {}) {
  const s = STYLES[style];
  const p = {};
  for (const d of s?.params || []) p[d.key] = params[d.key] ?? d.def;
  // the material sets the board's thickness unless one is given
  const material = s?.params?.some((d) => d.key === 'material') ? materialOf(p) : null;
  // (on the style's own board its own default stays: the die it was built from, 0.5 in corners, 0.6 in BIO)
  if (material) {
    p.material = material;
    if ((params.caliper == null || params.caliper === '') && material !== (s.materials || ['duplex'])[0]) p.caliper = MATERIALS[material].caliper.def;
  }
  validate(style, p);
  const g = s.build(p);
  if (material) {
    g.resolved = { ...g.resolved, material, caliper: +p.caliper };
    if (!(s.materials || ['duplex']).includes(material)) g.warnings = [...(g.warnings || []), `הסגנון נבנה ונבדק ל${s.materials.map((m) => MATERIALS[m].short).join(' / ')}. ב${MATERIALS[material].short} צריך קודם סכין של סכינאי בחומר הזה`];
    const c = MATERIALS[material].caliper;
    if (+p.caliper < c.min || +p.caliper > c.max) g.warnings = [...(g.warnings || []), `עובי ${p.caliper} מ״מ לא רגיל ל${MATERIALS[material].short} (${c.min}–${c.max})`];
  }
  // a style returns either a corner ring (with fillets) or a ready outline path (ArcPath)
  const outer = g.outer || roundedRing(g.ring);
  let outline = outer.poly;
  if (polygonArea(outline) < 0) outline = outline.slice().reverse();
  // move the unit to the origin (top-left of its bounding box)
  const b0 = polygonBBox(outline), dx = -b0.x0, dy = -b0.y0;
  const mv = (cmds) => cmds.map((c) => (c[0] === 'Z' ? c : [c[0], ...c.slice(1).map((v, i) => r6(v + (i % 2 ? dy : dx)))]));
  outline = outline.map(([x, y]) => [r6(x + dx), r6(y + dy)]);
  // (a template style draws its outline with its own cut lines: no separate outline path)
  const geom = [
    ...(outer.cmds.length ? [{ role: 'cut', cmds: mv(outer.cmds) }] : []),
    ...g.cuts.map((cmds) => ({ role: 'cut', cmds: mv(cmds) })),
    ...g.creases.map(([x1, y1, x2, y2]) => ({ role: 'crease', cmds: mv(line(x1, y1, x2, y2)) })),
    ...(g.creasePaths || []).map((cmds) => ({ role: 'crease', cmds: mv(cmds) })),
    ...(g.others || []).map(({ role, line: [x1, y1, x2, y2] }) => ({ role, cmds: mv(line(x1, y1, x2, y2)) })),
  ];
  const bbox = polygonBBox(outline);
  // the holes read off the photo of a recognised box (holes.mjs): knives the style does not draw, in the die's frame
  const ph = params.photoHoles && style !== 'photoBlank' ? photoHolesOn(params.photoHoles, outline, bbox, ownCuts(geom, outline)) : null;
  if (ph) geom.push(...ph.cuts.map((cmds) => ({ role: 'cut', cmds })));
  const dims = g.dims.map((d) => ({ ...d, value: typeof d.value === 'number' ? r2(d.value) : d.value }));
  if (ph?.cuts.length) dims.push({ key: 'photoHoles', label: 'חורים מהתמונה', value: holesInWords(ph.holes) });
  const warnings = ph?.dropped ? [...(g.warnings || []), `${ph.dropped} מהחורים שבתמונה לא נכנסו לסכין במידות האלה (מחוץ לקופסה, או על חיתוך של הסגנון)`] : g.warnings;
  return {
    type: 0, id: 0, count: 1, instances: [0], paths: [],
    outline, allOutlines: [outline], area: Math.abs(polygonArea(outline)), bbox, geom,
    style, dims, warnings, resolved: g.resolved, origin: [dx, dy],
  };
}

const CUT_COLOR = '#e6007e', CREASE_COLOR = '#1f6fd1';
// other rule types a style can draw (a die maker's die kept apart in its CF2)
const OTHER_COLOR = { partial: '#7a3fb8', perf: '#e08a00' };

// A job object compatible with analyze(): the parsed PDF is replaced by a stub (no artwork, no source page).
/**
 * The lid of a base (a tray's telescope lid): { style, params, clearance } or null when the style has none. The lid
 * is the same style, sized from the base by the board's thickness and its material's clearance; lidDepth defaults
 * to the base's D + 2.
 */
export function lidFor(style, params = {}, { lidDepth } = {}) {
  const s = STYLES[style];
  if (!s?.lid) return null;
  // (the holes read off the photo are the base's: the lid is another blank)
  const { photoHoles, ...baseParams } = params;
  const base = generateUnit(style, baseParams);
  const p = { ...baseParams, ...base.resolved };
  const clearance = MATERIALS[materialOf(p)].lidClearance;
  const depth = Number(lidDepth) > 0 ? +lidDepth : +p.D + 2;
  return { style, params: { ...baseParams, material: p.material, caliper: p.caliper, ...s.lid(p, base, depth, clearance, Number(lidDepth) > 0) }, clearance };
}

/** a job of one style; with { lid: true } the base and its lid as two elements laid out together (one set) */
export function generateJob(style, params, { lid = false, lidDepth } = {}) {
  const unit = generateUnit(style, params);
  const lidSpec = lid ? lidFor(style, params, { lidDepth }) : null;
  const lidUnit = lidSpec ? { ...generateUnit(lidSpec.style, lidSpec.params), type: 1, id: 1 } : null;
  const allGeom = [unit, ...(lidUnit ? [lidUnit] : [])].flatMap((u) => u.geom);
  const len = (role) => allGeom.filter((g) => g.role === role).reduce((s, g) => s + pathLength(g.cmds), 0);
  const count = (role) => allGeom.filter((g) => g.role === role).length;
  const others = Object.keys(OTHER_COLOR).filter((r) => count(r));
  const parsed = {
    page: { wMm: unit.bbox.w, hMm: unit.bbox.h, view: [0, 0, unit.bbox.w * 72 / 25.4, unit.bbox.h * 72 / 25.4], toMm: IDENTITY },
    colors: [
      { color: CUT_COLOR, paths: count('cut'), length: Math.round(len('cut')), widths: [] },
      { color: CREASE_COLOR, paths: count('crease'), length: Math.round(len('crease')), widths: [] },
      ...others.map((r) => ({ color: OTHER_COLOR[r], paths: count(r), length: Math.round(len(r)), widths: [] })),
    ],
    paths: [], artwork: { fills: 0, images: 0, shadings: 0 },
  };
  return {
    parsed, roles: { [CUT_COLOR]: 'cut', [CREASE_COLOR]: 'crease', ...Object.fromEntries(others.map((r) => [OTHER_COLOR[r], r])) },
    types: lidUnit ? [unit, lidUnit] : [unit], hasArtwork: false,
    generated: {
      style, name: STYLES[style].name, ref: STYLES[style].ref, params: unit.resolved, dims: unit.dims, warnings: unit.warnings,
      ...(lidUnit ? { lid: { style: lidSpec.style, params: lidUnit.resolved, dims: lidUnit.dims, clearance: lidSpec.clearance, lidDepth: lidSpec.params.D } } : {}),
    },
  };
}

export function jobName(style, p) {
  if (style === 'photoBlank') return blankName(p.description);
  const n = (v) => String(+(+v).toFixed(1));
  return `${style.toUpperCase()}_${n(p.L)}x${n(p.W)}x${n(p.D)}`;
}

const r2 = (v) => Math.round(v * 100) / 100;
const r6 = (v) => Math.round(v * 1e6) / 1e6;
