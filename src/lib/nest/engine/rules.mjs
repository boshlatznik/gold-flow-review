// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Die rule roles and rule catalogs shared by detection, PDF output, CF2 export and the UI.
//
// CF2 line type codes are configurable per job (die-maker software differs); defaults follow the
// common convention 1 = cut, 2 = crease, 3 = perforation, 4 = partial cut. Verify with your die maker.

export const ROLES = {
  cut:     { label: 'חיתוך',             spot: 'CutContour',    cmyk: [0, 1, 0, 0],     cf2Type: 1, layer: 'Die Cut' },
  crease:  { label: 'ביג',               spot: 'Crease',        cmyk: [1, 0, 0, 0],     cf2Type: 2, layer: 'Crease' },
  rcrease: { label: 'ביג הפוך',          spot: 'ReverseCrease', cmyk: [0.6, 0, 1, 0],   cf2Type: 2, layer: 'Reverse Crease' },
  perf:    { label: 'פרפורציה',          spot: 'Perforation',   cmyk: [0, 0.5, 1, 0],   cf2Type: 3, layer: 'Perforation' },
  partial: { label: 'ריץ (חיתוך חלקי)',  spot: 'PartialCut',    cmyk: [0.5, 1, 0, 0],   cf2Type: 4, layer: 'Partial Cut' },
};
export const ROLE_IDS = Object.keys(ROLES);            // all die roles (not 'ignore')
export const INTERIOR = new Set(ROLE_IDS.filter((r) => r !== 'cut')); // lines inside a unit
export const isDie = (role) => role in ROLES;

// Rule catalogs: id -> { label, pt (rule thickness in points), height (mm), dash: [cut, tie] mm }
export const RULES = {
  cut: [
    { id: 'c2-238', label: 'סכין 2pt × 23.80', pt: 2, height: 23.8 },
    { id: 'c3-238', label: 'סכין 3pt × 23.80', pt: 3, height: 23.8 },
    { id: 'c15-238', label: 'סכין 1.5pt × 23.80', pt: 1.5, height: 23.8 },
  ],
  crease: [
    { id: 'k2-236', label: 'ביג 2pt × 23.60', pt: 2, height: 23.6 },
    { id: 'k2-234', label: 'ביג 2pt × 23.40', pt: 2, height: 23.4 },
    { id: 'k2-232', label: 'ביג 2pt × 23.20', pt: 2, height: 23.2 },
    { id: 'k3-234', label: 'ביג 3pt × 23.40', pt: 3, height: 23.4 },
    { id: 'k3-232', label: 'ביג 3pt × 23.20', pt: 3, height: 23.2 },
    { id: 'k3-230', label: 'ביג 3pt × 23.00', pt: 3, height: 23.0 },
    { id: 'k4-226', label: 'ביג 4pt × 22.60 (גלי)', pt: 4, height: 22.6 },
  ],
  rcrease: [
    { id: 'r2-236', label: 'ביג הפוך 2pt × 23.60', pt: 2, height: 23.6 },
    { id: 'r3-234', label: 'ביג הפוך 3pt × 23.40', pt: 3, height: 23.4 },
  ],
  perf: [
    { id: 'p1-1', label: 'פרפורציה 1×1 מ״מ', pt: 2, height: 23.8, dash: [1, 1] },
    { id: 'p2-1', label: 'פרפורציה 2×1 מ״מ', pt: 2, height: 23.8, dash: [2, 1] },
    { id: 'p3-1', label: 'פרפורציה 3×1 מ״מ', pt: 2, height: 23.8, dash: [3, 1] },
    { id: 'p4-1', label: 'פרפורציה 4×1 מ״מ', pt: 2, height: 23.8, dash: [4, 1] },
    { id: 'p6-1', label: 'פרפורציה 6×1 מ״מ', pt: 2, height: 23.8, dash: [6, 1] },
    { id: 'p10-2', label: 'פרפורציה 10×2 מ״מ', pt: 2, height: 23.8, dash: [10, 2] },
    { id: 'p12-3', label: 'פרפורציה 12×3 מ״מ', pt: 2, height: 23.8, dash: [12, 3] },
  ],
  partial: [
    { id: 'z2-235', label: 'ריץ 2pt × 23.50', pt: 2, height: 23.5 },
    { id: 'z2-234', label: 'ריץ 2pt × 23.40', pt: 2, height: 23.4 },
    { id: 'z3-235', label: 'ריץ 3pt × 23.50', pt: 3, height: 23.5 },
  ],
};

// Resolves the job's rule choice per role: { role: { ...rule, cf2Type } }
export function resolveRules(choice = {}, cf2Types = {}) {
  const out = {};
  for (const role of ROLE_IDS) {
    const list = RULES[role];
    const rule = list.find((r) => r.id === choice[role]) || list[0];
    out[role] = { ...rule, cf2Type: +(cf2Types[role] ?? ROLES[role].cf2Type) };
  }
  return out;
}

// Standard press sheets (mm, width x height)
export const SHEETS = [
  [700, 1000], [720, 1020], [640, 900], [650, 920], [610, 860], [600, 900],
  [500, 700], [520, 720], [480, 680], [450, 640], [350, 500], [330, 480],
  [1000, 1400], [1020, 1420], [880, 1260],
];
