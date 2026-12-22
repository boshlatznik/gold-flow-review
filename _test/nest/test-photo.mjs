// Several photos of the same box (user, 19.10.2026): the per-photo check and the multi-photo suggestion,
// with a fake model (no API key needed).   node tools/test-photo.mjs
import { pathToFileURL as goldNestUrl } from 'node:url';
// GOLD FLOW: the reference files (customer files) stay in the GOLD-NEST folder — not in this repo. GOLD_NEST_DIR overrides
const GOLD_NEST = process.env.GOLD_NEST_DIR ? goldNestUrl(`${process.env.GOLD_NEST_DIR}/`) : new URL('../../../../gold-nest/', import.meta.url);
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { photoMismatch, suggestFromPhotos, MAX_PHOTOS, SCHEMA, SCHEMA_MULTI } from '../../src/lib/nest/engine/generator/photo.mjs';

const jpeg = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mediaType: 'image/jpeg' };
let ok = 0;
const check = async (name, fn) => {
  try { await fn(); ok++; console.log('ok   ', name); } catch (e) { console.log('FAIL ', name, '\n     ', e.message); process.exitCode = 1; }
};

// a fake model: returns the given JSON, records what it was sent
function fake(json) {
  const seen = { content: null, schema: null };
  const call = async (content, schema) => { seen.content = content; seen.schema = schema; return { json, model: 'fake' }; };
  return { call, seen };
}
const box = { features: ['בסיס', 'ארבע דפנות כפולות', 'אוזניים'], style: 'tray', fit: 'exact', unexplained: [], L: 129, W: 129, D: 35, caliper: 0.5, rulerFound: true, confidence: 'medium', notes: 'מגש' };

await check('same box in three photos: no mismatch (2 mm apart, 0 = not measurable in a close-up)', () => {
  assert.equal(photoMismatch([
    { photo: 1, style: 'tray', L: 129, W: 129, D: 35 },
    { photo: 2, style: 'tray', L: 131, W: 128, D: 0 },
    { photo: 3, style: 'tray', L: 0, W: 0, D: 36 },
  ]), '');
});

await check('different style between photos: mismatch, says which', () => {
  const m = photoMismatch([{ photo: 1, style: 'tray', L: 129, W: 129, D: 35 }, { photo: 2, style: 'ste', L: 129, W: 129, D: 35 }]);
  assert.match(m, /סגנון שונה/);
  assert.match(m, /תמונה 1/);
  assert.match(m, /תמונה 2/);
});

await check('a size 8 mm apart: mismatch on that size only, with the numbers', () => {
  const m = photoMismatch([{ photo: 1, style: 'ste', L: 80, W: 40, D: 120 }, { photo: 2, style: 'ste', L: 88, W: 40.5, D: 120 }]);
  assert.match(m, /^המידות לא מתאימות/);
  assert.match(m, /L: תמונה 1 80, תמונה 2 88 \(פער 8 מ״מ\)/);
  assert.doesNotMatch(m, /W:|D:/);
});

await check('big boxes: 3% tolerance (600 vs 615 = 2.5%) is still the same box', () => {
  assert.equal(photoMismatch([{ photo: 1, style: 'mailer', L: 600, W: 300, D: 100 }, { photo: 2, style: 'mailer', L: 615, W: 300, D: 100 }]), '');
});

await check('one photo: the old single-photo schema, no per-photo fields', async () => {
  const { call, seen } = fake(box);
  const r = await suggestFromPhotos([jpeg], { call });
  assert.equal(seen.schema, SCHEMA);
  assert.equal(seen.content.filter((c) => c.type === 'image').length, 1);
  assert.deepEqual([r.style, r.L, r.W, r.D, r.mismatch, r.photos], ['tray', 129, 129, 35, undefined, undefined]);
});

await check('three photos that agree: one request with all three, numbered; combined estimate, no mismatch', async () => {
  const { call, seen } = fake({ ...box, sameBox: true, mismatch: '', photos: [
    { photo: 1, style: 'tray', L: 129, W: 129, D: 35, rulerFound: true, note: 'כל המגש' },
    { photo: 2, style: 'tray', L: 130, W: 0, D: 0, rulerFound: true, note: 'קרוב לבסיס' },
    { photo: 3, style: 'tray', L: 0, W: 128, D: 35, rulerFound: false, note: 'זווית אחרת' },
  ] });
  const r = await suggestFromPhotos([jpeg, jpeg, jpeg], { call });
  assert.equal(seen.schema, SCHEMA_MULTI);
  assert.equal(seen.content.filter((c) => c.type === 'image').length, 3);
  assert.deepEqual(seen.content.filter((c) => c.type === 'text' && /^Photo \d:$/.test(c.text)).map((c) => c.text), ['Photo 1:', 'Photo 2:', 'Photo 3:']);
  assert.equal(r.count, 3);
  assert.equal(r.mismatch, '');
  assert.equal(r.photos.length, 3);
  assert.deepEqual([r.L, r.W, r.D], [129, 129, 35]);
});

await check('the model says "not the same box": its reason, the caller must stop', async () => {
  const { call } = fake({ ...box, sameBox: false, mismatch: 'תמונה 2 היא קופסת טאק, לא מגש', photos: [] });
  const r = await suggestFromPhotos([jpeg, jpeg], { call });
  assert.equal(r.mismatch, 'תמונה 2 היא קופסת טאק, לא מגש');
});

await check('the model says "same box" but its own numbers disagree: our check catches it', async () => {
  const { call } = fake({ ...box, sameBox: true, mismatch: '', photos: [
    { photo: 1, style: 'tray', L: 129, W: 129, D: 35, rulerFound: true, note: '' },
    { photo: 2, style: 'tray', L: 140, W: 129, D: 35, rulerFound: true, note: '' },
  ] });
  const r = await suggestFromPhotos([jpeg, jpeg], { call });
  assert.match(r.mismatch, /L: תמונה 1 129, תמונה 2 140/);
});

await check(`limits: no photo, more than ${MAX_PHOTOS}, or not an image — refused before any model call`, async () => {
  const { call, seen } = fake(box);
  await assert.rejects(() => suggestFromPhotos([], { call }), /לא נבחרה תמונה/);
  await assert.rejects(() => suggestFromPhotos(Array(MAX_PHOTOS + 1).fill(jpeg), { call }), new RegExp(`עד ${MAX_PHOTOS}`));
  await assert.rejects(() => suggestFromPhotos([{ ...jpeg, mediaType: 'application/pdf' }], { call }), /לא נתמך/);
  assert.equal(seen.content, null, 'the model was not called');
});

// a photo of a known die line: the style is picked and only its sizes are read (the die is built by the style)
await check('every generator style is offered to the model, with its own description, plus "none"', async () => {
  const { STYLES } = await import('../../src/lib/nest/engine/generator/styles.mjs');
  const { PROMPT, NONE } = await import('../../src/lib/nest/engine/generator/photo.mjs');
  for (const id of Object.keys(STYLES).filter((k) => !STYLES[k].hidden)) {
    assert.ok(SCHEMA.properties.style.enum.includes(id), `${id} not in the schema`);
    assert.ok(PROMPT.includes(`- ${id}:`), `${id} not described in the prompt`);
  }
  assert.ok(SCHEMA.properties.style.enum.includes(NONE) && SCHEMA_MULTI.properties.style.enum.includes(NONE));
});

await check('a known die line (BIO, from a die maker\'s die): the style and its sizes, marked as a template', async () => {
  const { call } = fake({ ...box, style: 'bio', L: 231, W: 158, D: 40 });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.template, r.L, r.W, r.D], [true, 'bio', true, 231, 158, 40]);
  assert.ok(r.styleName.includes('BIO'));
});

await check('a box that is none of the styles: not forced onto the nearest one, nothing to fill', async () => {
  const { call } = fake({ ...box, style: 'none', fit: 'none', notes: 'קופסת משושה' });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.notes], [false, null, 'קופסת משושה']);
});

// owner, 20.10.2026: a blank with handle holes and diagonal slots came back as a known style (crash lock)
await check('the closest style with parts it does not have (partial): not known, nothing to fill; says what is near and what does not fit', async () => {
  const { call } = fake({ ...box, style: 'crash', fit: 'partial', unexplained: ['שני חורי ידית אובליים', 'ארבעה חריצים אלכסוניים'], L: 233, W: 80, D: 55 });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.styleName, r.nearStyle, r.unexplained.length, r.L], [false, null, null, 'crash', 2, 233]);
  assert.ok(r.nearName.includes('קריסה'));
});

await check('"exact" with parts still unexplained, or an answer without a fit: not known', async () => {
  const a = await suggestFromPhotos([jpeg], { call: fake({ ...box, unexplained: ['חור ידית'] }).call });
  assert.deepEqual([a.known, a.style, a.nearStyle], [false, null, 'tray']);
  const { fit: _f, unexplained: _u, ...old } = box;
  const b = await suggestFromPhotos([jpeg], { call: fake(old).call });
  assert.deepEqual([b.known, b.fit], [false, 'partial']);
});

await check('our own check: the model says "exact" but lists a part of a kind the style never has (slots on a brunch tray) - not known; BIO\'s own notches and lock slots still fit BIO', async () => {
  const a = await suggestFromPhotos([jpeg], { call: fake({ ...box, style: 'trayEars', features: ['גוף מלבני', 'אוזניים בקצוות', 'חריצי נעילה מלבניים בדפנות'] }).call });
  assert.deepEqual([a.known, a.fit, a.nearStyle, a.unexplained], [false, 'partial', 'trayEars', ['חריצי נעילה מלבניים בדפנות']]);
  const b = await suggestFromPhotos([jpeg], { call: fake({ ...box, style: 'bio', features: ['בסיס', 'פינות מקופלות', 'כנף עם חריצי אצבע', 'כנף עם חריצי נעילה'] }).call });
  assert.deepEqual([b.known, b.style], [true, 'bio']);
  const c = await suggestFromPhotos([jpeg], { call: fake({ ...box, features: ['בסיס', 'דפנות כפולות', 'ללא חורים'] }).call });
  assert.equal(c.known, true, '"no holes" is not a hole');
});

await check('the model must list the parts and say how the style fits (schema and prompt)', async () => {
  const { PROMPT } = await import('../../src/lib/nest/engine/generator/photo.mjs');
  for (const k of ['features', 'fit', 'unexplained']) {
    assert.ok(SCHEMA.required.includes(k) && SCHEMA_MULTI.required.includes(k), `${k} required`);
  }
  assert.match(PROMPT, /every part of the blank is a part of that style/);
  assert.match(PROMPT, /When unsure, it is not "exact"/);
});

// a box that is none of the styles still gets its die line (owner, 20.10.2026): the model describes the blank, and
// the die is drawn from that description, every hole and slot included (refs/photo-blank: a tray with a hinged lid,
// vent slots and handle holes, described from its photo)
const trayLid = JSON.parse(fs.readFileSync(new URL('refs/photo-blank/tray-lid-vents.json', GOLD_NEST), 'utf8'));
const empty = { cols: [], rows: [], cells: [], cutBetween: [], holes: [], lines: [], notches: [] };

await check('the die described from a photo is a hidden style: not in the style list, not offered as a style', async () => {
  const { styleList } = await import('../../src/lib/nest/engine/generator/index.mjs');
  assert.ok(!styleList().some((x) => x.id === 'photoBlank'));
  assert.ok(!SCHEMA.properties.style.enum.includes('photoBlank'));
  assert.ok(SCHEMA.required.includes('blank') && SCHEMA_MULTI.required.includes('blank'));
});

await check('an unknown box: not known, and its die comes back as a description (every hole as a knife)', async () => {
  const { call } = fake({ ...box, style: 'trayEars', fit: 'partial', features: ['מכסה עם חריצי אוורור', 'חורי ידית'], unexplained: ['מכסה', 'חורי ידית'], blank: trayLid });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.blankStyle, r.blankError], [false, null, 'photoBlank', null]);
  assert.equal(r.blank.holes.length, 8);
  assert.equal(r.blankSize, '233 × 290.5');
});

await check('the described die rebuilds from { style: photoBlank, params: { description } }: outline, creases, all cuts', async () => {
  const { generateJob, jobName } = await import('../../src/lib/nest/engine/generator/index.mjs');
  const job = generateJob('photoBlank', { description: trayLid });
  const u = job.types[0];
  assert.deepEqual([+u.bbox.w.toFixed(1), +u.bbox.h.toFixed(1)], [233, 290.5]);
  const n = (role) => u.geom.filter((g) => g.role === role).length;
  assert.equal(n('crease'), 12, 'creases: tuck, lid, walls, side walls, ears, rim folds');
  const closed = u.geom.filter((g) => g.role === 'cut' && g.cmds.at(-1)[0] === 'Z').length;
  assert.equal(closed, 8, 'every hole and slot is a closed cut');
  assert.equal(jobName('photoBlank', job.generated.params), 'PHOTO_233x291');
  // rebuilt from its own saved parameters: the same die
  const again = generateJob('photoBlank', job.generated.params).types[0];
  assert.equal(JSON.stringify(again.geom), JSON.stringify(u.geom));
});

await check('a known style: no blank, even when the model sends one', async () => {
  const { call } = fake({ ...box, fit: 'exact', features: ['בסיס', 'ארבע דפנות כפולות', 'אוזניים'], unexplained: [], blank: trayLid });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.blank, r.blankStyle], [true, 'tray', null, null]);
  // a grid that is not the tray's, and no other tray-family style clearly better: the model's answer stays, with a note
  assert.match(r.notes, /הקפלים שבתיאור לא מאשרים את מגש דפנות כפולות/);
});

await check('an unknown box with an empty or broken description: no die, and the reason', async () => {
  const r1 = await suggestFromPhotos([jpeg], { call: fake({ ...box, style: 'none', fit: 'none', blank: empty }).call });
  assert.equal(r1.blank, null);
  assert.match(r1.blankError, /עמודות/);
  const clash = { ...trayLid, cells: [...trayLid.cells, { ...trayLid.cells[0], id: 'extra' }] };
  const r2 = await suggestFromPhotos([jpeg], { call: fake({ ...box, style: 'none', fit: 'none', blank: clash }).call });
  assert.match(r2.blankError, /באותו מקום/);
});

// ---- the style by the blank's folds (owner, 25.10.2026: W8133, our tray, came back in pricing as the 4 corners'
// gusset die at 269 × 199 × 35; "recognise it by the crease positions and the general shape") ----
const sqc = { tl: { type: 'none', dx: 0, dy: 0 }, tr: { type: 'none', dx: 0, dy: 0 }, br: { type: 'none', dx: 0, dy: 0 }, bl: { type: 'none', dx: 0, dy: 0 } };
const z0 = { left: 0, right: 0, top: 0, bottom: 0 };
const gc = (id, kind, col, row, extra = {}) => ({ id, kind, col, row, colSpan: 1, rowSpan: 1, inset: z0, corners: sqc, ...extra });
const chf = (dx, dy) => ({ type: 'chamfer', dx, dy });
const earIn = { left: 4, right: 4, top: 0, bottom: 0 };
// the owner's W8133 photo as a grid: 35 + 35 + 129 + 35 + 35 both ways (handwritten 35, 35 and 269), ears on the outer side panels
const w8133Grid = {
  cols: [35, 35, 129, 35, 35], rows: [35, 35, 129, 35, 35],
  cells: [
    gc('base', 'base', 2, 2), gc('wallT', 'wall', 2, 1), gc('outerT', 'wall', 2, 0, { corners: { ...sqc, tl: chf(6, 6), tr: chf(6, 6) } }),
    gc('wallB', 'wall', 2, 3), gc('outerB', 'wall', 2, 4, { corners: { ...sqc, bl: chf(6, 6), br: chf(6, 6) } }),
    gc('wallL', 'wall', 1, 2), gc('outerL', 'wall', 0, 2), gc('wallR', 'wall', 3, 2), gc('outerR', 'wall', 4, 2),
    gc('earTL', 'ear', 0, 1, { inset: earIn, corners: { ...sqc, tl: chf(8, 20), tr: chf(8, 20) } }),
    gc('earBL', 'ear', 0, 3, { inset: earIn, corners: { ...sqc, bl: chf(8, 20), br: chf(8, 20) } }),
    gc('earTR', 'ear', 4, 1, { inset: earIn, corners: { ...sqc, tl: chf(8, 20), tr: chf(8, 20) } }),
    gc('earBR', 'ear', 4, 3, { inset: earIn, corners: { ...sqc, bl: chf(8, 20), br: chf(8, 20) } }),
  ],
  cutBetween: [], holes: [], lines: [], notches: [],
};

await check('W8133: the model names the 4 corners\' gusset die at 269 × 199 × 35; the grid\'s folds are the tray\'s - tray 129 / 129 / 35, with a note', async () => {
  const { call } = fake({ ...box, style: 'lidTray', fit: 'exact', L: 269, W: 199, D: 35, overall: { w: 269, h: 269 }, blank: w8133Grid });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.L, r.W, r.D, r.blank], [true, 'tray', 129, 129, 35, null]);
  assert.equal(r.folds.said, 'lidTray');
  assert.ok(r.folds.changed && r.folds.cover[0] > 0.95 && r.folds.cover[1] > 0.95, JSON.stringify(r.folds));
  assert.match(r.notes, /לפי הקפלים: מגש דפנות כפולות/);
});

await check('the style the model named is confirmed by the folds, and its sizes come from them (the overall 269 read as L: 129)', async () => {
  const { call } = fake({ ...box, style: 'tray', fit: 'exact', L: 269, W: 269, D: 35, blank: w8133Grid });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.L, r.W, r.D, r.folds.changed], [true, 'tray', 129, 129, 35, false]);
});

await check('a model that says "none" gets no style from the folds (an unknown box is not forced into a style)', async () => {
  const { call } = fake({ ...box, style: 'none', fit: 'none', unexplained: [], blank: w8133Grid });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style], [false, null]);
  assert.equal(r.blankStyle, 'photoBlank');
});

await check('folds never turn a tray into a tube: the lid tray named as the 4 corners stays the model\'s, though a tuck box shares its folds', async () => {
  const { call } = fake({ ...box, style: 'corners4', fit: 'partial', unexplained: ['אוזני נעילה בלי קיפולי 45°'], blank: trayLid });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.nearStyle], [false, null, 'corners4']);
  assert.equal(r.folds.style, null);
});

// the backup model's two real answers on that photo (refs/photo-blank/w8133-backup-*.json): with the overall 269 × 269 it
// read from the handwriting, neither reaches the form - nothing known, nothing filled, and the reason
const backup = (f) => JSON.parse(fs.readFileSync(new URL(`refs/photo-blank/${f}`, GOLD_NEST), 'utf8'));
await check('W8133, the backup model\'s real answers: a grid that does not add up to the handwritten 269 × 269 is not trusted, nor its style', async () => {
  for (const f of ['w8133-backup-lidtray.json', 'w8133-backup-trayears.json']) {
    const { call } = fake({ ...backup(f), overall: { w: 269, h: 269 } });
    const r = await suggestFromPhotos([jpeg], { call });
    assert.deepEqual([r.known, r.style, r.blank], [false, null, null], f);
    assert.match(r.blankError, /לא מסתכמת לגודל הפריסה \(269×269\)/, f);
    assert.match(r.notes, /^.*לא בטוח: הפריסה שתוארה/, f);
    assert.ok(r.nearStyle, f);
  }
});

await check('W8133, the backup model\'s third real answer: sizes read right (129 / 129 / 35, overall 269 × 269), the single-wall tray named (199 × 199) - the one style that is 269 × 269 at those sizes: the tray', async () => {
  const { call } = fake(backup('w8133-backup-trayears-129.json'));
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.L, r.W, r.D, r.doubts], [true, 'tray', 129, 129, 35, []]);
  assert.match(r.notes, /לפי גודל הפריסה \(269×269\): מגש דפנות כפולות עם אוזניים \(Tray\) \(המודל אמר מגש עם אוזניים/);
});

await check('an answer whose die is not the blank\'s overall size is not trusted (a tray read at 269 / 269 / 35 is 409 wide)', async () => {
  const { call } = fake({ ...box, style: 'tray', fit: 'exact', L: 269, W: 269, D: 35, overall: { w: 269, h: 269 }, blank: { cols: [], rows: [], cells: [], cutBetween: [], holes: [], lines: [], notches: [] } });
  const r = await suggestFromPhotos([jpeg], { call });
  assert.deepEqual([r.known, r.style, r.nearStyle], [false, null, 'tray']);
  assert.match(r.notes, /יוצא 409×409, והפריסה 269×269/);
  // the same tray read right is the blank's size: known
  const ok2 = await suggestFromPhotos([jpeg], { call: fake({ ...box, style: 'tray', fit: 'exact', L: 129, W: 129, D: 35, overall: { w: 269, h: 269 }, blank: { cols: [], rows: [], cells: [], cutBetween: [], holes: [], lines: [], notches: [] } }).call });
  assert.deepEqual([ok2.known, ok2.style, ok2.doubts], [true, 'tray', []]);
});

// ---- the photo's own outline (owner, 26.10.2026: the crash-lock blank, sizes handwritten on it, came back in pricing as
// "a box from the photo" drawn as a 6 x 5 grid - the backup model's description, which nothing checked against the
// photo; refs/photo-cases, and the whole of it in tools/photo-protocol.mjs) ----
const { madeUpGrid, readSuggestion } = await import('../../src/lib/nest/engine/generator/photo.mjs');
const { photoSilhouette } = await import('../../src/lib/nest/engine/generator/silhouette.mjs');
const recorded = (f) => JSON.parse(fs.readFileSync(new URL(`refs/photo-cases/crash-293x235/answers/${f}`, GOLD_NEST), 'utf8')).answer;
const crashPhoto = { bytes: fs.readFileSync(new URL('refs/photo-cases/crash-293x235/photo.jpg', GOLD_NEST)), mediaType: 'image/jpeg' };

await check('a grid that is no blank (6 x 5 alike, a panel in every square) is never drawn - even with no photo to check it against', async () => {
  assert.match(madeUpGrid(recorded('grok-grid-none.json').blank), /רשת אחידה של 6×5/);
  assert.equal(madeUpGrid(w8133Grid), '');
  assert.equal(madeUpGrid(trayLid), '');
  const r = await suggestFromPhotos([jpeg], { call: fake(recorded('grok-grid-none.json')).call });
  assert.deepEqual([r.known, r.blank], [false, null]);
  assert.match(r.blankError, /אינו פריסה/);
});

await check('the real crash-lock photo with the backup model\'s grid and no style: the crash lock from the photo alone (its outline, and its folds seen where the 1-2-3 bottom\'s are not)', async () => {
  const r = await suggestFromPhotos([crashPhoto], { call: fake(recorded('grok-grid-none.json')).call });
  assert.deepEqual([r.known, r.style, r.L, r.W, r.D, r.blank, r.shape.by], [true, 'crash', 89, 50, 130, null, 'photo']);
  assert.match(r.notes, /לפי קו המתאר והקיפולים בתמונה: תחתית קריסה/);
  assert.ok(r.shape.grid.cover[0] < 0.5, 'the 6 x 5 grid is not the photo\'s blank');
});

await check('the model names the crash lock but calls it partial (its vent holes): the photo\'s outline confirms it, and its 12 vents and the half-moon of its tuck lock go into the die (0.45 m more knife)', async () => {
  const r = await suggestFromPhotos([crashPhoto], { call: fake(recorded('grok-grid-crash.json')).call });
  assert.deepEqual([r.known, r.style, r.L, r.shape.by], [true, 'crash', 89, 'outline']);
  assert.ok(r.cutDetails.includes('חורי אוורור'), JSON.stringify(r.cutDetails));
  const shapes = r.photoHoles.holes.map((h) => h.shape);
  assert.deepEqual([shapes.length, shapes.filter((s) => s === 'circle').length, shapes.filter((s) => s === 'segment').length], [13, 12, 1]);
  assert.match(r.notes, /בסכין גם החורים שבתמונה: חצי ירח, 12 עגולים/);
  assert.doesNotMatch(r.notes, /פרטי חיתוך שאינם בסגנון לא בסכין/);
  const { generateJob } = await import('../../src/lib/nest/engine/generator/index.mjs');
  const cut = (p) => generateJob('crash', p).parsed.colors[0].length, sizes = { L: r.L, W: r.W, D: r.D };
  const grow = cut({ ...sizes, photoHoles: r.photoHoles }) - cut(sizes);
  assert.ok(grow > 400 && grow < 520, `the knife grew ${grow} mm`);
});

await check('photos whose outline cannot be read say why, and the answer goes on as before (a light table to the frame, a ruler across the blank)', async () => {
  const lid = await photoSilhouette(fs.readFileSync(new URL('refs/photo-blank/tray-lid-vents.jpg', GOLD_NEST)), 'image/jpeg');
  assert.equal(lid.ok, false);
  assert.match(lid.why, /שולי התמונה/);
  const r = await suggestFromPhotos([{ bytes: fs.readFileSync(new URL('refs/photo-blank/tray-lid-vents.jpg', GOLD_NEST)), mediaType: 'image/jpeg' }], { call: fake({ ...box, style: 'trayEars', fit: 'partial', features: ['מכסה עם חריצי אוורור', 'חורי ידית'], unexplained: ['מכסה', 'חורי ידית'], blank: trayLid }).call });
  assert.deepEqual([r.known, r.blankStyle, r.shape.ok], [false, 'photoBlank', false]);
  assert.equal(r.blank.holes.length, 8, 'the model\'s own description, as before');
});

// the decisions on their own, with the photo's evidence given (outline-match.mjs shapeEvidence)
const traced = { outline: [[0, 0], [100, 0], [100, 60], [0, 60]], holes: [[[40, 20], [50, 20], [50, 30], [40, 30]]], creases: [[0, 30, 100, 30]], partials: [], from: '' };
const evidence = (o) => ({ ok: true, best: { style: 'crash', cover: [0.5, 0.5], params: {} }, said: null, grid: null, photo: { style: null }, trace: traced, scale: [0.5, 0.5], holes: 1, ms: 1, ...o });

await check('an unknown box whose description does not lie on the photo\'s outline: the die traced from the photo itself (outline, holes, folds)', async () => {
  const r = readSuggestion({ ...box, style: 'none', fit: 'none', blank: trayLid }, 'fake', null, evidence({ grid: { cover: [0.3, 0.4], mean: 5 } }));
  assert.deepEqual([r.known, r.blankStyle, r.shape.die], [false, 'photoBlank', 1]);
  assert.ok(r.blank.trace && r.blank.trace.holes.length === 1);
  assert.match(r.notes, /קו הסכין שורטט מקו המתאר בתמונה, בלי קווי קיפול \(התיאור של המודל לא תואם את התמונה: 30%\)/);
  const { generateJob } = await import('../../src/lib/nest/engine/generator/index.mjs');
  const u = generateJob('photoBlank', { description: r.blank }).types[0];
  assert.deepEqual([u.bbox.w, u.bbox.h, u.geom.filter((g) => g.role === 'crease').length], [100, 60, 1]);
  // the description that does lie on the photo stays the model's
  const r2 = readSuggestion({ ...box, style: 'none', fit: 'none', blank: trayLid }, 'fake', null, evidence({ grid: { cover: [0.8, 0.9], mean: 1 } }));
  assert.equal(r2.blank.holes.length, 8);
});

await check('a style the model calls exact that the photo\'s outline clearly does not have: a doubt, nothing filled', () => {
  const r = readSuggestion({ ...box, style: 'tray', fit: 'exact' }, 'fake', null, evidence({ best: { style: 'crash', cover: [0.82, 0.8], params: {} }, said: { style: 'tray', cover: [0.3, 0.35], params: {} } }));
  assert.deepEqual([r.known, r.style], [false, null]);
  assert.match(r.notes, /קו המתאר בתמונה לא מתאים למגש דפנות כפולות/);
});

await check('the outline confirms the model\'s style only where the photo does not show it lacks that style\'s folds', () => {
  const said = { style: 'tray', cover: [0.9, 0.9], params: { L: 129, W: 129, D: 35 } };
  const r = readSuggestion({ ...box, fit: 'partial', unexplained: ['חור'] }, 'fake', null, evidence({ best: said, said: { ...said, folds: { share: 0.2, mm: 400 } } }));
  assert.equal(r.known, false);
  const r2 = readSuggestion({ ...box, fit: 'partial', unexplained: ['חור'] }, 'fake', null, evidence({ best: said, said: { ...said, folds: { share: 0.8, mm: 400 } } }));
  assert.deepEqual([r2.known, r2.style, r2.shape.by], [true, 'tray', 'outline']);
});

// ---- the photo's holes on the recognised style's die (owner, 26.10.2026: "תוסיף לסכין של סגנון שזוהה מתמונה את
// החורים וחצי הירח שנקראו מהתמונה, כדי שמחיר המבלט יכלול אותם"; holes.mjs) ----
const { fitHole, photoHoleCmds, normalizePhotoHoles, ownCuts, HOLES } = await import('../../src/lib/nest/engine/generator/holes.mjs');
const { generateJob, generateUnit } = await import('../../src/lib/nest/engine/generator/index.mjs');
const { flatten, pathLength } = await import('../../src/lib/nest/engine/geom.mjs');
// a shape as a photo shows it: its outline on the half-millimetre steps of the pixels
const pixelRing = (h) => flatten(photoHoleCmds(h), 0.05).map(([x, y]) => [Math.round(x * 2) / 2, Math.round(y * 2) / 2]);
const turn = (a, b, period) => Math.abs((((a - b) % period) + period * 1.5) % period - period / 2);

await check('a hole in the photo is read as the shape a die maker cuts - a circle, a half-moon, an oval, a slot, a rectangle - and print, a pen line or a speck is no knife', () => {
  for (const h of [
    { shape: 'circle', cx: 50, cy: 40, w: 12, h: 12, angle: 0 },
    { shape: 'segment', cx: 50, cy: 40, w: 24, h: 9, angle: 90 },
    { shape: 'segment', cx: 50, cy: 40, w: 20, h: 10, angle: -30 },
    { shape: 'oval', cx: 50, cy: 40, w: 30, h: 14, angle: 20 },
    { shape: 'slot', cx: 50, cy: 40, w: 40, h: 8, angle: 0 },
    { shape: 'rect', cx: 50, cy: 40, w: 30, h: 20, angle: 10 },
  ]) {
    const f = fitHole(pixelRing(h));
    assert.equal(f.shape, h.shape, `${h.shape}: ${JSON.stringify(f)}`);
    assert.ok(Math.abs(f.w - h.w) <= 1.2 && Math.abs(f.h - h.h) <= 1.2 && Math.hypot(f.cx - h.cx, f.cy - h.cy) <= 1, `${h.shape}: ${JSON.stringify(f)}`);
    if (h.shape !== 'circle') assert.ok(turn(f.angle, h.angle, h.shape === 'segment' ? 360 : 180) <= 4, `${h.shape} angle: ${JSON.stringify(f)}`);
  }
  assert.equal(fitHole([[0, 0], [30, 0], [30, 6], [6, 6], [6, 30], [0, 30]]).why, 'irregular');
  assert.equal(fitHole([[0, 0], [40, 0], [40, 1], [0, 1]]).why, 'thin');
  assert.equal(fitHole([[0, 0], [3, 0], [3, 3], [0, 3]]).why, 'small');
});

await check('the photo\'s holes go into the style\'s die: its knife grows by their perimeters, a hole off the die or on the style\'s own cut is left out (and said), the lid gets none', () => {
  const p = { L: 89, W: 50, D: 130 }, u = generateUnit('crash', p), { w, h } = u.bbox;
  const ring = { shape: 'circle', cx: w / 2, cy: h / 2, w: 12, h: 12, angle: 0 }, moon = { shape: 'segment', cx: w / 2 + 30, cy: h / 2, w: 14, h: 5, angle: 90 };
  const photoHoles = { size: [w, h], holes: [ring, moon, { ...ring, cx: -20, cy: 10 }] };
  const plain = generateJob('crash', p), job = generateJob('crash', { ...p, photoHoles });
  const grow = job.parsed.colors[0].length - plain.parsed.colors[0].length, want = pathLength(photoHoleCmds(ring)) + pathLength(photoHoleCmds(moon));
  assert.ok(Math.abs(grow - want) <= 1.5, `grew ${grow}, the holes ${want}`);
  assert.equal(job.types[0].dims.find((d) => d.key === 'photoHoles').value, 'עגול, חצי ירח');
  assert.match(job.generated.warnings.join(' '), /1 מהחורים שבתמונה לא נכנסו לסכין/);
  // a hole where the style draws its own cut is that cut (a BIO lid's lock slot)
  const styled = ['bio', 'corners4', 'bioShnitzel', 'lidTray', 'tort'].map((st) => ({ st, u: generateUnit(st, {}) })).find((x) => ownCuts(x.u.geom, x.u.outline).length);
  const seg = flatten(ownCuts(styled.u.geom, styled.u.outline)[0], 0.3)[0];
  const on = generateUnit(styled.st, { photoHoles: { size: [styled.u.bbox.w, styled.u.bbox.h], holes: [{ ...ring, w: 6, h: 6, cx: seg[0], cy: seg[1] }] } });
  assert.equal(on.geom.filter((g) => g.role === 'cut').length, styled.u.geom.filter((g) => g.role === 'cut').length, `${styled.st}: the photo's hole on its own cut`);
  // the base's holes are not the lid's
  const tray = { L: 129, W: 129, D: 35 }, tu = generateUnit('tray', tray);
  const both = generateJob('tray', { ...tray, photoHoles: { size: [tu.bbox.w, tu.bbox.h], holes: [{ ...ring, cx: tu.bbox.w / 2, cy: tu.bbox.h / 2 }] } }, { lid: true });
  const bare = generateJob('tray', tray, { lid: true });
  assert.deepEqual(both.types.map((t) => t.geom.filter((g) => g.role === 'cut').length), [bare.types[0].geom.filter((g) => g.role === 'cut').length + 1, bare.types[1].geom.filter((g) => g.role === 'cut').length]);
});

await check('the holes as given by another app are checked: a size, known shapes, finite numbers, at most HOLES.count', () => {
  const ring = { shape: 'circle', cx: 10, cy: 10, w: 8, h: 8, angle: 0 };
  assert.equal(normalizePhotoHoles(null), null);
  assert.equal(normalizePhotoHoles([ring]), null);
  assert.equal(normalizePhotoHoles({ size: [0, 100], holes: [ring] }), null);
  assert.equal(normalizePhotoHoles({ size: [100, 100], holes: [{ ...ring, shape: 'star' }, { ...ring, cx: 'x' }, { ...ring, w: -1 }, { ...ring, w: 5000 }] }), null);
  assert.equal(normalizePhotoHoles({ size: [100, 100], holes: Array(200).fill(ring) }).holes.length, HOLES.count);
  // a die with nonsense for its holes is the plain die
  assert.equal(generateUnit('crash', { photoHoles: { size: 'x', holes: 7 } }).geom.length, generateUnit('crash', {}).geom.length);
});

await check('the photo\'s holes go on the die only where the model too lists a hole (a spot of print is none), and the note says what went in', () => {
  const said = { style: 'tray', cover: [0.9, 0.9], params: { L: 129, W: 129, D: 35 } };
  const placed = [];
  const ev = evidence({ best: said, said: { ...said, folds: { share: 0.8, mm: 400 } } });
  Object.defineProperty(ev, 'holesOn', { value: (style, params) => { placed.push([style, params]); return { size: [269, 269], holes: [{ shape: 'circle', cx: 134.5, cy: 134.5, w: 12, h: 12, angle: 0 }], cover: [0.9, 0.9], skipped: { shape: 0, die: 0 } }; } });
  const r = readSuggestion({ ...box, fit: 'partial', unexplained: ['חור אוורור באמצע הבסיס'] }, 'fake', null, ev);
  assert.deepEqual([r.known, r.style, r.photoHoles?.holes.length], [true, 'tray', 1]);
  assert.deepEqual(placed[0], ['tray', said.params], 'on the die as fitted to the outline');
  assert.match(r.notes, /בסכין גם החורים שבתמונה: עגול/);
  assert.doesNotMatch(r.notes, /פרטי חיתוך שאינם בסגנון לא בסכין/);
  assert.equal(readSuggestion({ ...box }, 'fake', null, ev).photoHoles, undefined);
  assert.equal(readSuggestion({ ...box, features: [...box.features, 'ללא חורים'] }, 'fake', null, ev).photoHoles, undefined);
});

console.log(`\n${ok} ok${process.exitCode ? ' · FAILED' : ''}`);
