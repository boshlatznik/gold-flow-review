// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Corner-glued trays, 4 and 6 corners on the folder-gluer, as made at the plant. Defaults reproduce the owner's dies:
//   corners4 = the 0.5 kg tray with a tuck lid (refs/corners/4corners-0.5kg.pdf, 369 x 632.3 mm). The 1.5 kg tray
//              (refs/corners/4corners-1.5kg.pdf, 500 x 649.5) is L 289, W 215, D 85, rim 20, rimCut 8.5, ear 48.3,
//              earSlant 4.5, earFold 1, perf 0, tuck 49, lockW 40.
//   corners6 = the same bottom with a skirted lid as in die 08.31 (refs/corners/6corners-lid-08.31.pdf, 275 x 200 x 63;
//              only its lid is the reference: the owner says the 6-corner bottom is the 4-corner one).
//
// Layout (mm, y down): base L (x, along the front and back walls) by W; front wall above it, back wall below it, lid
// below the back wall. The front and back walls carry ears (glue flaps) that are glued inside the side walls. Each side
// wall has a 45° fold from each base corner, starting at a V relief, so the glued box folds flat and opens in one move;
// an optional rim strip folds inside. The side walls hinge one caliper outside the base, over the ears.
// corners4 lid: flat, on the back wall one caliper above it, rounded tuck with a tuck lock whose two corners catch in
// two V notches of the front wall. corners6 lid: one caliper wider each side, two mm deeper than the base, side skirts
// cut back at 30° at the hinge, a front skirt whose ears are glued inside the side skirts (45° folds): corners 5 and 6.
// Sizes are crease to crease (allow 0), like the die maker's drawings.

import { ArcPath } from './contour.mjs';

const TAN30 = Math.tan(Math.PI / 6);
const r1 = (v) => Math.round(v * 10) / 10;
const pick = (v, def) => (v === '' || v == null || !Number.isFinite(+v) ? def : +v);
const on = (v) => +v === 1;

const GAP = 2;          // side wall end edges stay this far inside the base edge line
const EAR_GAP = 1;      // ears stop this far before the base corner / the lid hinge
const PERF_DIAG = 15.6; // cut-crease step on the 45° folds (0.5 kg die)
const PERF_STOP = 11;   // the 45° fold is a plain crease for this last stretch before the rim crease
const TUCK_WING = 14;   // tuck crease inset from the lid sides (both dies)
const TUCK_SLIT = 3.2;  // relief slit at each end of the tuck crease
const TUCK_CREASE = 1.2; // the tuck crease runs this far inside the lid
const TUCK_FOOT = 19;   // tuck: where its rounded sides meet the straight free edge, from the lid side

// a free cubic on an ArcPath (it has lines and circular arcs only)
function cubic(path, c1, c2, to, n = 16) {
  const p0 = path.cur;
  path.cmds.push(['C', ...c1, ...c2, ...to]);
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    path.poly.push([0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * to[k]));
  }
  path.cur = to.slice();
}

// a line split into alternating crease / cut pieces, starting and ending as told
function perfLine(a, b, n, creases, cuts, firstCrease = true) {
  for (let i = 0; i < n; i++) {
    const p = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n];
    const q = [a[0] + ((b[0] - a[0]) * (i + 1)) / n, a[1] + ((b[1] - a[1]) * (i + 1)) / n];
    if ((i % 2 === 0) === firstCrease) creases.push([...p, ...q]);
    else cuts.push([['M', ...p], ['L', ...q]]);
  }
}
// odd piece count near `step` mm each, so a base line starts and ends with crease (the corners stay attached)
const oddPieces = (len, step = 18.5) => { const n = Math.max(1, Math.round(len / step)); return n % 2 ? n : n + (len / step > n ? 1 : -1); };

function build(p, kind) {
  const t = +p.caliper, L = +p.L, W = +p.W, D = +p.D, warnings = [];
  const o = t;                                   // side wall hinge outside the base
  const e = pick(p.ear, r1(0.83 * D)), s = pick(p.earSlant, 6), v = pick(p.relief, 5.3);
  const rim = pick(p.rim, kind === 'corners4' ? 22.5 : 0);
  const rimCut = rim > 0 ? Math.min(rim, pick(p.rimCut, r1(0.8 * rim))) : 0;
  const perf = on(p.perf), earFold = on(p.earFold);
  const lid = kind === 'corners6' ? 'skirt' : on(pick(p.lid, 1)) ? 'tuck' : 'none';
  const lock = lid === 'tuck' && on(pick(p.lock, 1));
  const T = pick(p.tuck, r1(0.461 * D));
  const lockW = pick(p.lockW, Math.max(20, Math.min(40, Math.round(0.176 * L))));
  const notchIn = Math.max(3, pick(p.notchIn, 7.5));
  const h = pick(p.skirt, 28), hs = pick(p.side, 28), eL = pick(p.lidEar, 30), lidExtra = pick(p.lidExtra, 2);
  const lo = t;                                   // skirted lid: one caliper wider each side
  const Yh = W + D + (lid === 'tuck' ? t : 0);    // lid hinge (back wall top edge when there is no lid)
  const backGap = lid === 'tuck' ? EAR_GAP : 0;
  const Yt = Yh + W;                              // tuck lid: its free edge (the tuck below)
  const Yf = Yh + W + lidExtra;                   // skirted lid: front edge (front skirt below)
  const wallOut = o + D + rim;                    // outer edge of the side wall (rim included)

  if (2 * e > W - 2 * EAR_GAP) warnings.push('האוזניים ארוכות מחצי הרוחב W: האוזן הקדמית והאחורית ייפגשו על הדופן הצדדית');
  // 45° fold: the line from the side wall's own base corner (one caliper out), drawn from where it crosses the V
  // relief (dx0 out, y0 down) to the outer edge
  const dx0 = v + o / 2, y0v = v - o / 2;
  const diagRun = wallOut - dx0;
  const meet = W / 2 - y0v;
  if (diagRun > meet) warnings.push('הדופן והשפה גבוהות מחצי הרוחב W: קיפולי ה־45° נפגשים לפני קצה הדופן');
  if (e > D + rim) warnings.push('האוזן רחבה מגובה הדופן והשפה');
  if (lid === 'tuck' && lock && lockW + 2 * 14 > L - 2 * TUCK_WING) warnings.push('נעילת הטאק רחבה מדי לאורך L');

  // ---- one side of the outline, top to bottom: nodes { p, arc?: { c, via } } (arc = how we reach p) ----
  const side = (sg) => {
    const X = (dx) => (sg < 0 ? -dx : L + dx);
    const n = (dx, y) => ({ p: [X(dx), y] });
    const nodes = [
      // front ear, then the die maker's small round where the ear meets the V relief at the base corner
      n(0, -D), n(e, -D + s), n(e, -EAR_GAP - s), n(0.1, -EAR_GAP), n(-0.3, -0.7), n(-0.2, -0.2),
      // side wall front end: V relief, end edge, rim chamfer
      n(v, v), n(2 * v - GAP, GAP),
    ];
    if (rimCut > 0) nodes.push(n(wallOut - rimCut, GAP), n(wallOut, GAP + rimCut * TAN30));
    else nodes.push(n(wallOut, GAP));
    nodes.push(n(wallOut, W - GAP), n(2 * v - GAP, W - GAP), n(v, W - v), n(-0.2, W + 0.2), n(-0.3, W + 0.7));
    // back ear
    nodes.push(n(0.1, W + EAR_GAP), n(e, W + EAR_GAP + s), n(e, Yh - backGap - s), n(0, Yh - backGap));
    if (lid === 'tuck') nodes.push(n(0, Yt));
    if (lid === 'skirt') {
      // side skirt: cut back at 30° from the hinge corner, a 10 mm round where it meets the outer edge
      const kx = lo + hs, K = [X(kx), Yh + kx * TAN30];
      const d1 = [(K[0] - X(0)) / Math.hypot(K[0] - X(0), K[1] - Yh), (K[1] - Yh) / Math.hypot(K[0] - X(0), K[1] - Yh)];
      const R = 10, phi = Math.acos(d1[1]), d = R * Math.tan(phi / 2);
      const A = [K[0] - d1[0] * d, K[1] - d1[1] * d], B = [K[0], K[1] + d];
      const c = [B[0] - sg * R, B[1]];
      nodes.push({ p: A }, { p: B, arc: { c } });
      nodes.push(n(kx, Yf - 2.5), n(lo + 2.5, Yf - 2.5), n(lo, Yf));
      // front skirt ear (glued inside the side skirt)
      nodes.push(n(lo + 2.5, Yf + 2.5), n(lo + eL, Yf + 2.5), n(lo + eL, Yf + h - 3), n(lo, Yf + h));
    }
    return nodes;
  };
  // the same side walked bottom to top: reaching node i now comes from node i + 1, along the segment that led into i + 1
  const reverse = (nodes) => {
    const out = [];
    for (let i = nodes.length - 1; i >= 0; i--) out.push({ p: nodes[i].p, arc: i < nodes.length - 1 ? nodes[i + 1].arc : undefined });
    return out;
  };

  const path = new ArcPath([0, -D]);
  const go = (q) => (q.arc ? path.arc(q.p, q.arc.c, q.arc.via || null) : path.line(q.p));
  // top edge (front wall), left to right, with the two lock notches
  const xs = lock ? [L / 2 - lockW / 2, L / 2 + lockW / 2] : [];
  if (lock) {
    // V notches the tuck lock's corners catch in, 6 deep. notchIn = where the inner side meets the edge: up to 8, a
    // 45° side easing into the edge (0.5 kg: 7.5); longer, a straight side (1.5 kg: 13)
    const [a, b] = xs, ease = notchIn <= 8;
    [[a - 6, -D], [a - 0.4, -D + 5.8], [a, -D + 6], [a + 0.4, -D + 5.8]].forEach((q) => path.line(q));
    if (ease) { path.line([a + 5.1, -D + 0.9]); cubic(path, [a + 5.7, -D + 0.3], [a + notchIn - 0.9, -D], [a + notchIn, -D], 6); } else path.line([a + notchIn, -D]);
    path.line([b - notchIn, -D]);
    if (ease) cubic(path, [b - notchIn + 0.9, -D], [b - 5.7, -D + 0.3], [b - 5.1, -D + 0.9], 6);
    [[b - 0.4, -D + 5.8], [b, -D + 6], [b + 0.4, -D + 5.8], [b + 6, -D]].forEach((q) => path.line(q));
  }
  side(1).forEach(go);
  // bottom edge, right to left
  if (lid === 'tuck') {
    const w = Math.min(TUCK_FOOT, L / 4);
    path.line([L - 0.5, Yt]);
    cubic(path, [L - 0.5, Yt + 0.385 * T], [L - 0.385 * w, Yt + 0.75 * T], [L - w, Yt + T]);
    path.line([w, Yt + T]);
    cubic(path, [0.385 * w, Yt + 0.75 * T], [0.5, Yt + 0.385 * T], [0.5, Yt]);
  }
  reverse(side(-1)).forEach(go);
  path.close();

  // ---- creases and inner cuts ----
  const creases = [], cuts = [];
  const both = (f) => { f(-1); f(1); };
  const X = (sg, dx) => (sg < 0 ? -dx : L + dx);
  // base lines
  const baseLine = (a, b) => (perf ? perfLine(a, b, oddPieces(Math.hypot(b[0] - a[0], b[1] - a[1])), creases, cuts) : creases.push([...a, ...b]));
  baseLine([0, 0], [L, 0]);
  baseLine([0, W], [L, W]);
  // side wall hinges: from where they meet the V reliefs (one caliper in from each base line)
  both((sg) => baseLine([X(sg, o), o], [X(sg, o), W - o]));
  both((sg) => {
    creases.push([X(sg, 0), -D, X(sg, 0), 0], [X(sg, 0), W, X(sg, 0), Yh - backGap]); // ear hinges
    if (rim > 0) creases.push([X(sg, o + D), GAP, X(sg, o + D), W - GAP]);           // rim crease
    // 45° folds from the V reliefs to the outer edge (or where the two meet)
    const run = Math.min(diagRun, meet);
    for (const [y0, dy] of [[y0v, 1], [W - y0v, -1]]) {
      const a = [X(sg, dx0), y0], b = [X(sg, dx0 + run), y0 + dy * run];
      if (perf) {
        const stop = Math.max(0, Math.min(run, o + D - PERF_STOP - dx0));
        const n = 2 * Math.max(1, Math.round((stop * Math.SQRT2) / (2 * PERF_DIAG)));
        const m = [X(sg, dx0 + stop), y0 + dy * stop];
        if (stop > 0) perfLine(a, m, n, creases, cuts);
        if (run > stop) creases.push([...m, ...b]);
      } else creases.push([...a, ...b]);
    }
    if (earFold) {
      // ear folds (1.5 kg die): a second hinge crease 3 mm out and a 45° fold that lies on the wall's fold when glued
      const yTop = -D + (s * 3) / e, yBot = Yh - backGap - (s * 3) / e;
      creases.push([X(sg, 3), yTop, X(sg, 3), -8], [X(sg, 3), -8, X(sg, Math.min(e, 3 + (D - 8 - s))), -8 - Math.min(e - 3, D - 8 - s)]);
      creases.push([X(sg, 3), W + 8, X(sg, 3), yBot], [X(sg, 3), W + 8, X(sg, Math.min(e, 3 + (D - 8 - s))), W + 8 + Math.min(e - 3, D - 8 - s)]);
    }
  });
  if (lid === 'tuck') {
    creases.push([0, Yh, L, Yh], [TUCK_WING, Yt - TUCK_CREASE, L - TUCK_WING, Yt - TUCK_CREASE]);
    cuts.push([['M', 0, Yt], ['L', TUCK_WING, Yt], ['L', TUCK_WING, Yt - TUCK_SLIT]], [['M', L, Yt], ['L', L - TUCK_WING, Yt], ['L', L - TUCK_WING, Yt - TUCK_SLIT]]);
    if (lock) {
      const yc = Yt - TUCK_CREASE, [a, b] = xs;
      cuts.push([['M', a - 7, yc + 17], ['L', a, yc + 10], ['L', b, yc + 10], ['L', b + 7, yc + 17]]);
      for (const xc of xs) cuts.push([['M', xc, -D + 6], ['L', xc, -D + 11]]);
    }
  }
  if (lid === 'skirt') {
    creases.push([0, Yh, L, Yh], [-lo, Yf, L + lo, Yf]);
    both((sg) => {
      // lid side crease and front-skirt ear hinge: one line, from the 30° cut at the hinge to the skirt's free edge
      creases.push([X(sg, lo), Yh + lo * TAN30, X(sg, lo), Yf + h]);
      creases.push([X(sg, lo + 2.5), Yf - 2.5, X(sg, lo + hs), Yf - hs]);
    });
  }

  const dims = [
    { key: 'L', label: 'בסיס L (לאורך הדופן הקדמית)', nominal: L, value: L },
    { key: 'W', label: 'בסיס W (לאורך הדופן הצדדית)', nominal: W, value: W },
    { key: 'D', label: 'דופן D', nominal: D, value: D },
    { key: 'ear', label: 'רוחב אוזן', value: e },
    ...(rim > 0 ? [{ key: 'rim', label: 'רצועת שפה', value: rim }] : []),
    ...(lid === 'tuck' ? [{ key: 'lid', label: 'מכסה (מהציר לטאק)', value: W }, { key: 'tuck', label: 'טאק', value: T }] : []),
    ...(lid === 'skirt' ? [{ key: 'lid', label: 'מכסה', value: `${r1(L + 2 * lo)} × ${r1(W + lidExtra)}` }, { key: 'skirt', label: 'שוליים קדמיים / צדדיים', value: `${h} / ${hs}` }] : []),
  ];
  const glue = kind === 'corners6' ? 'c6' : 'c4';
  return {
    outer: { cmds: path.cmds, poly: path.poly }, ring: null, creases, cuts, warnings, dims,
    resolved: { ...p, ear: e, earSlant: s, relief: v, rim, rimCut, tuck: T, lockW, notchIn, lid, glue },
  };
}

export const corners4 = (p) => build(p, 'corners4');
export const corners6 = (p) => build(p, 'corners6');

const BASE = (L, W, D) => [
  { key: 'L', label: 'אורך L (בסיס, לאורך הדופן הקדמית)', unit: 'מ״מ', def: L, min: 40, step: 0.5, main: true },
  { key: 'W', label: 'רוחב W (בסיס, לאורך הדופן הצדדית)', unit: 'מ״מ', def: W, min: 40, step: 0.5, main: true },
  { key: 'D', label: 'גובה דופן D', unit: 'מ״מ', def: D, min: 10, step: 0.5, main: true },
  { key: 'caliper', label: 'עובי קרטון', unit: 'מ״מ', def: 0.5, min: 0.1, max: 3, step: 0.05, main: true, hint: 'הדופן הצדדית מתקפלת עובי אחד מחוץ לבסיס, מעל האוזניים' },
];
const TRAY = (rimDef) => [
  { key: 'ear', label: 'רוחב אוזן', unit: 'מ״מ', auto: '0.83×D', min: 5, max: 300, step: 0.1 },
  { key: 'earSlant', label: 'שיפוע קצות האוזן', unit: 'מ״מ', def: 6, min: 0, max: 30, step: 0.1 },
  { key: 'earFold', label: 'קיפול אלכסוני באוזן (0/1)', unit: '', def: 0, min: 0, max: 1, step: 1, hint: 'ביג כפול בציר האוזן וקיפול 45° שנופל על קיפול הדופן (1.5 ק״ג)' },
  { key: 'rim', label: 'רצועת שפה בדופן הצדדית (0 = בלי)', unit: 'מ״מ', def: rimDef, min: 0, max: 80, step: 0.5 },
  { key: 'rimCut', label: 'שיפוע קצה השפה (רוחב)', unit: 'מ״מ', auto: '0.8× שפה', min: 0, max: 80, step: 0.5 },
  { key: 'perf', label: 'חיתוך־ביג בבסיס ובאלכסונים (0/1)', unit: '', def: rimDef ? 1 : 0, min: 0, max: 1, step: 1, hint: 'לסירוגין חיתוך וביג, לקרטון עבה. 0 = ביג רגיל' },
  { key: 'relief', label: 'חריץ V בפינת הבסיס', unit: 'מ״מ', def: 5.3, min: 0, max: 20, step: 0.1 },
];

export const CORNER_STYLES = {
  corners4: {
    name: '4 פינות — מגש מודבק עם מכסה וטאק', ref: 'corner-glued tray, 4 glued corners (plant dies 0.5 / 1.5 kg)',
    desc: 'בסיס, דופן קדמית ואחורית עם אוזניים שנדבקות בתוך הדפנות הצדדיות, קיפול 45° מכל פינת בסיס ורצועת שפה. מכסה על הדופן האחורית עם טאק מעוגל ונעילת טאק. ברירת המחדל = סכין 0.5 ק״ג. המידות = מביג לביג.',
    params: [
      ...BASE(159, 215, 82), ...TRAY(22.5),
      { key: 'lid', label: 'מכסה עם טאק (0/1)', unit: '', def: 1, min: 0, max: 1, step: 1 },
      { key: 'tuck', label: 'עומק טאק', unit: 'מ״מ', auto: '0.461×D', min: 10, max: 120, step: 0.1 },
      { key: 'lock', label: 'נעילת טאק (0/1)', unit: '', def: 1, min: 0, max: 1, step: 1, hint: 'חריץ בטאק ושני חריצי V בדופן הקדמית' },
      { key: 'lockW', label: 'רוחב נעילת הטאק', unit: 'מ״מ', auto: '0.176×L', min: 10, max: 80, step: 0.5 },
      { key: 'notchIn', label: 'חריץ V בדופן הקדמית: אורך הצד הפנימי', unit: 'מ״מ', def: 7.5, min: 3, max: 30, step: 0.5 },
    ],
    build: corners4,
  },
  corners6: {
    name: '6 פינות — מגש מודבק עם מכסה שוליים', ref: '4-corner bottom + skirted lid (plant die 08.31)',
    desc: 'תחתית 4 פינות, ומכסה עם שוליים: אוזני השוליים הקדמיים נדבקים בתוך השוליים הצדדיים (קיפול 45°), קצה השוליים ליד הציר חתוך ב־30°. המידות = מביג לביג.',
    params: [
      ...BASE(200, 275, 63), ...TRAY(0),
      { key: 'skirt', label: 'שוליים קדמיים', unit: 'מ״מ', def: 28, min: 5, max: 120, step: 0.5 },
      { key: 'side', label: 'שוליים צדדיים', unit: 'מ״מ', def: 28, min: 5, max: 120, step: 0.5 },
      { key: 'lidEar', label: 'אוזני השוליים הקדמיים', unit: 'מ״מ', def: 30, min: 5, max: 120, step: 0.5 },
      { key: 'lidExtra', label: 'המכסה ארוך מהבסיס ב־', unit: 'מ״מ', def: 2, min: 0, max: 10, step: 0.5 },
    ],
    build: corners6,
  },
};
