// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)
// Board materials for the generator (owner, 22.10.2026: "תבין את ההבדל בין מארזי קרטון גלי e או b לבין מארזים
// מדופלקס ... שינוי בחומר הגלם ישנה את הפריסה"). The material sets the caliper default and every allowance that
// follows from the board's thickness: panels, glue flap, slots between flaps, 180° folds, lid clearance.
//
// Duplex is printed folding board. E and B are the plant's mounted board: a printed duplex or liner sheet mounted on
// E or B flute (the "הצמדה" station). Numbers are folding-carton / FEFCO rules of thumb as starting values (atlas,
// chapter 5): every one is to be set from die makers' files as they come in. Measured so far: the E-flute base + lid
// 340x310x110 (a 180° fold = two creases about 3.5 mm apart, about 2 t; lid panel = base + 5 on a single-wall side,
// + 12 on a double-wall side).

export const MATERIALS = {
  duplex: {
    label: 'דופלקס / קרטון', short: 'דופלקס',
    caliper: { def: 0.45, min: 0.25, max: 0.8 },
    crease: 'k2-236',
    glueFlap: { min: 10, max: 15 },
    slot: (t) => 0,              // flaps meet on a cut line
    fold180: (t) => Math.max(1, 2 * t), // gap between the two creases of a 180° fold
    lidClearance: 0.75,          // per side, inside the lid over the outside of the base
  },
  E: {
    label: 'גל E (מוצמד)', short: 'גל E',
    caliper: { def: 1.6, min: 1.1, max: 2.2 },
    crease: 'k3-234',
    glueFlap: { min: 25, max: 30 },
    slot: (t) => 2 * t,
    fold180: (t) => 2 * t + 0.3,
    lidClearance: 1.25,
  },
  B: {
    label: 'גל B (מוצמד)', short: 'גל B',
    caliper: { def: 3.0, min: 2.4, max: 3.8 },
    crease: 'k4-226',
    glueFlap: { min: 30, max: 35 },
    slot: (t) => 2 * t,
    fold180: (t) => 2 * t + 0.5,
    lidClearance: 1.75,
  },
};

export const MATERIAL_IDS = Object.keys(MATERIALS);

/** the material of a style's parameters (duplex when none is given) */
export function materialOf(p = {}) {
  return MATERIALS[p.material] ? p.material : 'duplex';
}

/** the `material` parameter every style carries, first in its list */
export const P_MATERIAL = {
  key: 'material', label: 'חומר', type: 'choice', def: 'duplex', main: true,
  options: MATERIAL_IDS.map((id) => ({ value: id, label: MATERIALS[id].label, short: MATERIALS[id].short, caliper: MATERIALS[id].caliper.def })),
  hint: 'דופלקס, או קרטון מוצמד על גל E / B. קובע את העובי ואת כל התוספות בסכין',
};
