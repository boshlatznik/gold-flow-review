// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// High-level job API used by the server and the CLI.
import { parsePdfPages } from './parse.mjs';
import { parseCf2 } from './cf2read.mjs';
import { guessRoles, extractPieces } from './shapes.mjs';
import { checkScale } from './scale.mjs';
import { nestParallel } from './parallel.mjs';
import { writeSheetPdf } from './output.mjs';
import { writeCf2 } from './cf2.mjs';
import { resolveRules, ROLE_IDS, ROLES, RULES, SHEETS } from './rules.mjs';
import { MATERIALS } from './generator/materials.mjs';
import { transformPath, apply, flatten } from './geom.mjs';

export const TYPE_COLORS = ['#3b6fd4', '#e8892b', '#2f9e6b', '#b14ad6', '#d64a6a', '#7a8a17'];

export const isCf2 = (bytes) => Buffer.from(bytes.subarray(0, 16)).toString('latin1').trimStart().startsWith('$BOF');

/**
 * Accepts a PDF or a CF2 file (CF2 roles come from its line types). A PDF is read page by page: each page gets its
 * own colour roles and units, and every unit remembers its page (a lid or an insert drawn on page 2).
 * roles: the user's colour roles, for every page. adjust: the user's corrections,
 *   { scales: { [page]: scale }, asCrease: [{ page, x1, y1, x2, y2 }], split: [{ page, x, y }] }
 * (asCrease: cut lines that are really creases, e.g. the line between two parts that are one; split: a point on
 * the die lines of a shape to cut into its regions), in page mm at scale 1, so they stay valid when a scale is
 * applied later.
 */
export async function analyze(bytes, roles = null, adjust = {}) {
  const override = roles && Object.keys(roles).length ? roles : null;
  let pages, numPages, source;
  if (isCf2(bytes)) {
    const { parsed, roles: cfRoles } = parseCf2(Buffer.from(bytes).toString('latin1'));
    Object.assign(parsed.page, { number: 1, scale: 1 });
    parsed.autoRoles = cfRoles;
    pages = [parsed]; numPages = 1; source = 'cf2';
  } else {
    ({ pages, numPages } = await parsePdfPages(bytes, { scales: adjust?.scales || {} }));
    for (const p of pages) p.autoRoles = guessRoles(p);
  }
  const pageRoles = pages.map((p) => ({ ...p.autoRoles, ...(override || {}) }));
  const types = [], links = [];
  pages.forEach((p, i) => {
    const n = p.page.number, s = p.page.scale || 1;
    const mine = (list) => (list || []).filter((q) => q.page === n);
    const found = extractPieces(p, pageRoles[i], {
      asCrease: mine(adjust?.asCrease).map((q) => [q.x1 * s, q.y1 * s, q.x2 * s, q.y2 * s]),
      split: mine(adjust?.split).map((q) => [q.x * s, q.y * s]),
    });
    // back to page mm at scale 1
    const line = (q) => ({ page: n, x1: q[0] / s, y1: q[1] / s, x2: q[2] / s, y2: q[3] / s });
    const base = types.length;
    for (const t of found) {
      t.page = n; t.type = types.length;
      if (t.splitAt) t.splitAt = { page: n, x: t.splitAt[0] / s, y: t.splitAt[1] / s };
      if (t.separators) t.separators = t.separators.map(line);
      types.push(t);
    }
    for (const l of found.links || []) links.push({ a: base + l.a, b: base + l.b, hint: l.hint, sep: l.sep.map(line) });
  });
  return {
    parsed: pages[0], pages, numPages, source, types, links,
    roles: combinedRoles(pages, pageRoles),
    scale: source === 'cf2' ? [] : pages.map((p) => ({ page: p.page.number, applied: p.page.scale, ...checkScale(p) })),
    hasArtwork: pages.some((p) => p.artwork.fills + p.artwork.images + p.artwork.shadings > 20),
  };
}

// One role per colour for the screen: the user's, or the die role a page gave it (a colour that is the die on
// one page and plain text on another stays the die), else ignore.
function combinedRoles(pages, pageRoles) {
  const best = new Map();
  pages.forEach((p, i) => p.colors.forEach((c) => {
    const role = pageRoles[i][c.color] || 'ignore', b = best.get(c.color);
    const rank = (x) => (x.role === 'ignore' ? 0 : 1);
    if (!b || rank({ role }) > rank(b) || (rank({ role }) === rank(b) && c.length > b.len)) best.set(c.color, { role, len: c.length });
  }));
  return Object.fromEntries([...best].map(([c, b]) => [c, b.role]));
}

function pageColors(pages) {
  const by = new Map();
  for (const p of pages) for (const c of p.colors) {
    let m = by.get(c.color);
    if (!m) by.set(c.color, (m = { color: c.color, paths: 0, length: 0, widths: new Set() }));
    m.paths += c.paths; m.length += c.length;
    for (const w of c.widths) m.widths.add(w);
  }
  return [...by.values()].map((m) => ({ ...m, widths: [...m.widths].sort((a, b) => a - b) })).sort((a, b) => b.length - a.length);
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export function describe(job) {
  const { parsed, roles, types, hasArtwork } = job;
  const pages = job.pages || [parsed];
  // a file holding several different parts: suggest its own proportions as the set (1 tray + 2 lids)
  const g = types.length > 1 ? types.map((t) => t.count).reduce(gcd) : 0;
  const links = new Map();
  for (const l of job.links || []) {
    const k = l.a + ':' + l.b, prev = links.get(k);
    links.set(k, { a: l.a, b: l.b, hint: !!(l.hint || prev?.hint) });
  }
  return {
    page: { w: round(parsed.page.wMm), h: round(parsed.page.hMm) },
    pages: pages.length, numPages: job.numPages || pages.length,
    hasArtwork,
    catalog: { roles: Object.fromEntries(ROLE_IDS.map((r) => [r, { label: ROLES[r].label, cf2Type: ROLES[r].cf2Type, rules: RULES[r] }])), sheets: SHEETS },
    colors: pageColors(pages).map((c) => ({ color: c.color, paths: c.paths, length: Math.round(c.length), widths: c.widths, role: roles[c.color] || 'ignore' })),
    types: types.map((t, i) => ({
      type: t.type, count: t.count, autoCrease: !!t.autoCrease, page: t.page || 1,
      w: round(t.bbox.w), h: round(t.bbox.h), area: Math.round(t.area),
      color: TYPE_COLORS[i % TYPE_COLORS.length],
      svg: typeSvg(t, parsed, roles, TYPE_COLORS[i % TYPE_COLORS.length]),
      // (a die the generator drew has no stray graphics: its free lines - lock slits, rim folds - are meant)
      orphans: job.generated ? [] : orphanLines(t),
      suggestedRatio: g ? t.count / g : 1,
      splittable: !!t.splittable,
      // cut lines crossing the part from edge to edge (they would cut it in two)
      separators: (t.separators || []).length,
    })),
    links: [...links.values()],
    // per page: the scale the dimension labels point to, and any scale the user applied
    scale: (job.scale || []).filter((s) => s.verdict !== 'none' || s.applied !== 1),
  };
}

// Open die lines inside a unit whose two ends touch nothing (no other die line, not the outline):
// usually artwork drawn in the knife colour and width (table rules, underlines). Reported, not removed.
function orphanLines(t) {
  const segs = t.geom.map((g) => flatten(g.cmds, 0.1));
  const all = segs.flatMap((s, gi) => s.map((q) => [...q, gi]));
  const ol = t.outline.map((p, i) => [...p, ...t.outline[(i + 1) % t.outline.length], -1]);
  const near = (x, y, gi) => [...all, ...ol].some((q) => q[4] !== gi && distSeg(x, y, q) < 1.0);
  const out = [];
  segs.forEach((s, gi) => {
    if (!s.length || t.geom[gi].cmds.some((c) => c[0] === 'Z')) return;
    const a = s[0], b = s.at(-1);
    if (Math.hypot(b[2] - a[0], b[3] - a[1]) < 0.5) return; // closed shape
    if (near(a[0], a[1], gi) || near(b[2], b[3], gi)) return;
    const len = s.reduce((n, q) => n + Math.hypot(q[2] - q[0], q[3] - q[1]), 0);
    out.push({ role: t.geom[gi].role, length: round(len), at: [round(a[0] - t.bbox.x0), round(a[1] - t.bbox.y0)] });
  });
  return out;
}

function distSeg(px, py, [x1, y1, x2, y2]) {
  const vx = x2 - x1, vy = y2 - y1, L2 = vx * vx + vy * vy;
  const u = L2 ? Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / L2)) : 0;
  return Math.hypot(x1 + vx * u - px, y1 + vy * u - py);
}

const OPPOSITE = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' };

// Sheet margins from gripper settings: gripper edge, anti-gripper (tail) edge, and the two sides.
export function marginsFrom(p) {
  if (p.margins) return { top: +p.margins.top, right: +p.margins.right, bottom: +p.margins.bottom, left: +p.margins.left };
  const g = p.gripper || 'bottom', side = +(p.sideMm ?? 10);
  const m = { top: side, right: side, bottom: side, left: side };
  m[g] = +(p.gripperMm ?? 12);
  m[OPPOSITE[g]] = +(p.antiGripperMm ?? 10);
  return m;
}

/**
 * p: { sheetW, sheetH, gripper, gripperMm, antiGripperMm, sideMm, gapX, gapY (or gap), bleed,
 *      style: 'max'|'grid', includeGraphics, timeLimit, rules: {role: ruleId}, cf2Types: {role: n}, cf2Mode: 'sub'|'flat', jobName,
 *      types: [{ type, ratio, rotations }] }
 */
export async function runLayout(job, srcBytes, p) {
  const types = job.types.map((t) => {
    const cfg = (p.types || []).find((x) => x.type === t.type) || {};
    return { ...t, ratio: Math.max(0, cfg.ratio ?? 1), rotations: cfg.rotations && cfg.rotations.length ? cfg.rotations : [0, 90, 180, 270] };
  }).filter((t) => t.ratio > 0);
  const gapX = Math.max(0, +(p.gapX ?? p.gap ?? 0)), gapY = Math.max(0, +(p.gapY ?? p.gap ?? 0));
  const margins = marginsFrom(p);
  const opts = {
    sheetW: +p.sheetW, sheetH: +p.sheetH, gapX, gapY, margins,
    timeLimitMs: Math.min(180, Math.max(5, +p.timeLimit || 30)) * 1000,
    style: p.style === 'grid' ? 'grid' : 'max',
    polishMs: 4000,
  };
  job.nfpCache = job.nfpCache || new Map();
  const layout = await nestParallel(types, opts, job.nfpCache);
  if (!layout.sets) return { layout, pdf: null, cf2: null, types };

  // a generated job's crease rule follows its board when none is chosen (quote 26/Q00004: E flute laid out with the
  // duplex 2pt crease; the board's own rule, materials.mjs: duplex 2pt, E 3pt x 23.4, B 4pt x 22.6)
  const board = MATERIALS[job.generated?.params?.material];
  const choice = { ...(p.rules || {}) };
  if (!choice.crease && board?.crease) choice.crease = board.crease;
  const rules = resolveRules(choice, p.cf2Types);
  const usedRoles = ROLE_IDS.filter((r) => types.some((t) => t.geom.some((g) => g.role === r)));
  const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const units = types.map((t) => `${t.ratio * layout.sets}x E${t.type + 1}`).join(' + ');
  const ruleText = usedRoles.map((r) => `${r} ${rules[r].pt}pt x ${rules[r].height}${rules[r].dash ? ' ' + rules[r].dash.join('x') : ''}`).join(', ');
  const gapText = gapX === gapY ? `gap ${gapX}` : `gap X${gapX} Y${gapY}`;
  const slug = `${p.jobName || 'GOLD-NEST'} | ${layout.sets} sets (${units}) | sheet ${opts.sheetW}x${opts.sheetH} | ${gapText} | ${ruleText} | ${date}`;
  const bleed = Math.max(0, +p.bleed || 0);
  const pdf = await writeSheetPdf({
    srcBytes, parsed: job.parsed, pages: job.pages, roles: job.roles, types, layout,
    opts: {
      ...opts, includeGraphics: !!p.includeGraphics && job.source !== 'cf2', gripper: p.gripper || 'bottom', slug, title: p.jobName, rules,
      // graphics bleed never reaches past half the gap (neighbours would overprint each other)
      bleedX: Math.min(bleed, gapX / 2), bleedY: Math.min(bleed, gapY / 2),
    },
  });
  const cf2 = writeCf2({
    types, layout, rules, sheetW: opts.sheetW, sheetH: opts.sheetH, name: p.jobName,
    mode: p.cf2Mode === 'flat' ? 'flat' : 'sub', gripper: p.gripper || 'bottom', margins, text: slug,
  });
  return { layout, pdf, cf2, types, rules, usedRoles };
}

export function sheetSvg(job, types, layout, p) {
  const W = +p.sheetW, H = +p.sheetH, m = marginsFrom(p);
  const colorOf = new Map(job.types.map((t, i) => [t.type, TYPE_COLORS[i % TYPE_COLORS.length]]));
  const typeById = new Map(types.map((t) => [t.type, t]));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 ${W + 10} ${H + 10}" class="sheet">`];
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" class="sheet-bg"/>`);
  out.push(`<rect x="${m.left}" y="${m.top}" width="${W - m.left - m.right}" height="${H - m.top - m.bottom}" class="sheet-usable"/>`);
  const g = p.gripper || 'bottom';
  const gr = { top: [0, 0, W, m.top], bottom: [0, H - m.bottom, W, m.bottom], left: [0, 0, m.left, H], right: [W - m.right, 0, m.right, H] }[g];
  out.push(`<rect x="${gr[0]}" y="${gr[1]}" width="${gr[2]}" height="${gr[3]}" class="gripper"/>`);
  for (const pl of layout.placements) {
    const col = colorOf.get(pl.type);
    out.push(`<path d="${polyD(pl.outline)}" fill="${col}" fill-opacity="0.16" stroke="none"/>`);
    const t = typeById.get(pl.type);
    for (const g of t.geom) {
      out.push(`<path d="${cmdsD(transformPath(g.cmds, pl.matrix))}" class="r-${g.role}"/>`);
    }
  }
  out.push('</svg>');
  return out.join('');
}

function typeSvg(t, parsed, roles, color) {
  const b = t.bbox, pad = Math.max(b.w, b.h) * 0.04;
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x0 - pad} ${b.y0 - pad} ${b.w + 2 * pad} ${b.h + 2 * pad}">`];
  parts.push(`<path d="${polyD(t.outline)}" fill="${color}" fill-opacity="0.15"/>`);
  for (const g of t.geom) {
    parts.push(`<path d="${cmdsD(g.cmds)}" class="r-${g.role}"/>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

const r2 = (n) => Math.round(n * 100) / 100;
const round = (n) => Math.round(n * 10) / 10;
function polyD(poly) { return 'M' + poly.map(([x, y]) => `${r2(x)} ${r2(y)}`).join('L') + 'Z'; }
function cmdsD(cmds) {
  return cmds.map((c) => c[0] === 'Z' ? 'Z' : c[0] + c.slice(1).map(r2).join(' ')).join('');
}
export { apply };
