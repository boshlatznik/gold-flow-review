// זיהוי קופסה מתמונה (בעלים, 20.10.2026): קופסה לא מוכרת שזוהתה כסגנון קיים (הבאג), ובחירת המודל בבדיקה ההפוכה — קודם
// כל המודלים עונים מהתמונות, ורק אחר כך קובץ הסכין של היצרן קובע (הכי קרוב, ובשוויון המהיר); SKILL לכל מודל מהפספוסים
// שלו; פעם בחודש לבד. AI מדומה (בלי מפתחות); קבצי הסכין נבנים כאן מהמנוע עצמו — לא קבצי לקוחות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as die from "@/lib/mes/die-layout-api";
import * as photo from "@/lib/mes/api/ai-photo";
import * as bench from "@/lib/mes/ai/photo-bench.server";
import { loadJob, nestJob, photoSuggest } from "@/lib/nest/nest.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function plant() {
  const uid = `ph-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const me = must(await api.bootstrap({ plantName: "מפעל תמונות" }));
  return { uid, plantId: me.plantId };
}

// no test here reaches the network or a paid AI: every model answer comes from a fake fetcher, and anything else that
// calls fetch fails loudly (the tests that swap globalThis.fetch put this guard back)
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`ai-photo tests must not reach the network: ${String(url)}`);
}) as typeof fetch;
process.env.XAI_API_KEY = "test-key";
delete process.env.AI_GATEWAY_API_KEY;
const answer = (o: Record<string, unknown>) => ({ features: ["בסיס"], fit: "exact", unexplained: [], L: 0, W: 0, D: 0, caliper: 0.5, rulerFound: true, confidence: "medium", notes: "", ...o });
const reply = (json: unknown, model = "fake") => new Response(JSON.stringify({ model, choices: [{ message: { content: JSON.stringify(json) } }] }), { status: 200 });

// a blank that is none of the styles (a tray with a handle hole and a vent slot) — made up for the test
const SQ = { type: "none", dx: 0, dy: 0 };
const cell = (id: string, kind: string, col: number, row: number) => ({ id, kind, col, row, colSpan: 1, rowSpan: 1, inset: { left: 0, right: 0, top: 0, bottom: 0 }, corners: { tl: SQ, tr: SQ, br: SQ, bl: SQ } });
const TRAY_BLANK = {
  cols: [40, 160, 40],
  rows: [40, 120, 40],
  cells: [cell("back", "wall", 1, 0), cell("left", "wall", 0, 1), cell("base", "base", 1, 1), cell("right", "wall", 2, 1), cell("front", "wall", 1, 2)],
  cutBetween: [],
  holes: [
    { cell: "base", shape: "oval", cx: 80, cy: 60, w: 50, h: 20, angle: 0, r: 0 },
    { cell: "front", shape: "slot", cx: 80, cy: 20, w: 40, h: 8, angle: 30, r: 0 },
  ],
  lines: [],
  notches: [],
};
const STE = { L: 80, W: 40, D: 120, caliper: 0.4 };

/** the die maker's file for a test: a die the engine builds, one up, written as CF2 (base64) */
const dies = new Map<string, string>();
async function dieFile(style: string, params: Record<string, unknown>): Promise<string> {
  const key = JSON.stringify([style, params]);
  if (!dies.has(key)) {
    const job = await loadJob({ kind: "gen", style, params } as never);
    const r = await nestJob(job, null, { sheetW: 500, sheetH: 500, gripper: "bottom", gripperMm: 12, antiGripperMm: 10, sideMm: 10, gapX: 4, gapY: 4, rotations: [0], style: "max", timeLimit: 2, jobName: "T" });
    dies.set(key, Buffer.from(r.cf2, "latin1").toString("base64"));
  }
  return dies.get(key)!;
}

// two test photos, told apart by their bytes; a fake AI that answers per model and per photo
const NONE_IMG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x11, 0x11]).toString("base64");
const STE_IMG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x22, 0x22, 0x22]).toString("base64");
type Seen = { model: string; prompt: string }[];
function fakeAi(table: Record<string, { none: unknown; ste: unknown }>, seen: Seen = []) {
  return (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { model: string; messages: { content: { type: string; text?: string; image_url?: { url: string } }[] }[] };
    const parts = body.messages[0]!.content;
    seen.push({ model: body.model, prompt: parts.filter((c) => c.type === "text").map((c) => c.text).join("\n") });
    const img = parts.find((c) => c.type === "image_url")?.image_url?.url ?? "";
    const row = table[body.model];
    if (!row) return new Response("no such model", { status: 404 });
    return reply(img.includes(NONE_IMG) ? row.none : row.ste, body.model);
  }) as unknown as typeof fetch;
}
const STE_RIGHT = answer({ style: "ste", features: ["גוף", "לשונית הדבקה", "כנפי סגירה"], L: 80, W: 40, D: 120 });
const RIGHT = { none: answer({ style: "none", fit: "none", features: ["בסיס", "ארבע דפנות", "חור ידית אובלי", "חריץ אוורור"], blank: TRAY_BLANK, L: 160, W: 120, D: 40 }), ste: STE_RIGHT };
const WRONG_ON_NONE = { none: answer({ style: "crash", features: ["גוף", "תחתית קריסה"] }), ste: STE_RIGHT };

/** two test photos with their die makers' files: a straight tuck box 80×40×120, and the tray that is none of the styles */
// (CI speed, 23.11.2026) working out a die file's truth fits every style to the tray: a CPU minute or more each time. The
// test "a test photo counts only with the die maker's file" checks that work; the tests that only need the two photos
// ready get the first plant's rows (truth and stored files as the site saved them) copied into their own plant.
const TRAY_NOTE = "מגש עם ידית";
let refCopy: { ids: { ste: string; none: string } } | null = null;
async function addRefs(plantId: string) {
  if (refCopy) {
    const cols = ((await raw(`select column_name from information_schema.columns where table_name = 'ai_photo_refs' and column_name not in ('id', 'plant_id')`)) as { column_name: string }[]).map((c) => `"${c.column_name}"`).join(", ");
    const copy = async (from: string, note: string) => {
      const id = crypto.randomUUID();
      await raw(`insert into ai_photo_refs (id, plant_id, ${cols}) select $1, $2, ${cols} from ai_photo_refs where id = $3`, [id, plantId, from]);
      await raw(`update ai_photo_refs set note = $1 where id = $2`, [note, id]);
      return { id };
    };
    return { ste: await copy(refCopy.ids.ste, ""), none: await copy(refCopy.ids.none, TRAY_NOTE) };
  }
  const made = await addRefsFresh();
  refCopy = { ids: { ste: made.ste.id, none: made.none.id } };
  return made;
}
async function addRefsFresh() {
  const ste = must(await photo.addPhotoRef({ data: STE_IMG, type: "image/jpeg", expectStyle: "ste", die: { name: "STE.cf2", data: await dieFile("ste", STE) } } as never));
  const none = must(await photo.addPhotoRef({ data: NONE_IMG, type: "image/jpeg", expectStyle: "none", note: TRAY_NOTE, die: { name: "TRAY.cf2", data: await dieFile("photoBlank", { description: TRAY_BLANK }) } } as never));
  return { ste, none };
}

test("the owner's photo (20.10): an unknown blank the model calls 'crash lock' with parts that style lacks is not a known style; the reply names the near style and what does not fit", async () => {
  const fetcher = (async () => reply(answer({ style: "crash", fit: "partial", unexplained: ["שני חורי ידית אובליים", "ארבעה חריצים אלכסוניים"], L: 233, W: 80, D: 55 }))) as unknown as typeof fetch;
  const r = await photoSuggest([{ bytes: Buffer.from(NONE_IMG, "base64"), mediaType: "image/jpeg" }], fetcher);
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.deepEqual([r.known, r.style, r.unexplained.length, r.L], [false, null, 2, 233]);
  assert.match(r.nearName, /קריסה/);
  // the model says "exact" but its own list has a handle hole, which a crash-lock box never has: our check refuses it
  const exactButHole = (async () => reply(answer({ style: "crash", features: ["גוף", "תחתית קריסה", "חור ידית אובלי"] }))) as unknown as typeof fetch;
  const r2 = await photoSuggest([{ bytes: Buffer.from(NONE_IMG, "base64"), mediaType: "image/jpeg" }], exactButHole);
  assert.ok(r2.kind === "ok" && !r2.known && r2.unexplained.includes("חור ידית אובלי"), JSON.stringify(r2));
});

test("a test photo counts only with the die maker's file (owner 20.10: 'לא עושים השוואה ללא ה PDF'): without it — 'missing' and no comparison; the file gives the truth (style and sizes, or none); a wrong mark is shown as a conflict and the file decides; not a PDF / CF2 — refused", async () => {
  const { plantId } = await plant();
  const bare = must(await photo.addPhotoRef({ data: STE_IMG, type: "image/jpeg", expectStyle: "ste" } as never));
  assert.equal(bare.truth, null);
  fails(await photo.startPhotoBench(), /אין תמונות בדיקה עם קובץ סכין/);
  const state = must(await photo.photoBenchState());
  assert.deepEqual([state.refs[0]!.dieName, state.refs[0]!.truth], ["", null], "shown as 'חסר PDF'");
  fails(await photo.attachPhotoRefDie({ id: bare.id, name: "x.pdf", data: Buffer.from("hello").toString("base64") } as never), /PDF או CF2/);

  // the file attached afterwards: the straight tuck box and its sizes, as they rebuild the die
  const t = must(await photo.attachPhotoRefDie({ id: bare.id, name: "STE.cf2", data: await dieFile("ste", STE) } as never));
  assert.equal(t.style, "ste");
  for (const k of ["L", "W", "D"] as const) assert.ok(Math.abs(t.params![k]! - STE[k]) < 0.5, `${k} ${t.params![k]}`);
  assert.ok(t.mean! < 0.5 && !t.conflict, JSON.stringify(t));
  assert.ok(t.colors.length >= 1, "the file's colours, for fixing roles");
  // marked as something else: the conflict is shown, and the file still decides
  const wrong = must(await photo.addPhotoRef({ data: NONE_IMG, type: "image/jpeg", expectStyle: "rte", die: { name: "STE.cf2", data: await dieFile("ste", STE) } } as never));
  assert.equal(wrong.truth!.style, "ste");
  assert.match(wrong.truth!.conflict, /הסגנון rte לא מתאים לקובץ הסכין/);
  // a blank that is none of the styles
  const tray = must(await photo.addPhotoRef({ data: NONE_IMG, type: "image/jpeg", expectStyle: "none", die: { name: "TRAY.cf2", data: await dieFile("photoBlank", { description: TRAY_BLANK }) } } as never));
  assert.deepEqual([tray.truth!.style, tray.truth!.size], ["none", [240, 200]]);
  assert.equal((await bench.listRefs(plantId)).filter(bench.hasDie).length, 3);
  // the same two photos and files the other tests need, already worked out: they copy these rows (addRefs)
  refCopy ??= { ids: { ste: bare.id, none: tray.id } };
});

test("the reverse check (owner 20.10): stage 1 — every model answers from the photos only, kept whole with its time (no score); stage 2 — the die makers' files: the closest wins, every model learns its SKILL from its misses, and the site's photo button then uses the winner with its SKILL", async () => {
  const m = await plant();
  process.env.AI_PHOTO_MODELS = "model-a,model-b";
  try {
    const refs = await addRefs(m.plantId);
    const run = await bench.startRun(m.plantId, "manual");
    const seen: Seen = [];
    const fetcher = fakeAi({ "model-a": RIGHT, "model-b": WRONG_ON_NONE }, seen);
    const a = await bench.runModel(m.plantId, run.id, "model-a", fetcher);
    const b = await bench.runModel(m.plantId, run.id, "model-b", fetcher);
    assert.deepEqual([a.answers, a.errors, b.answers, b.errors], [4, 0, 4, 0], "2 photos × 2 tries each");
    // stage 1 only: the answers as they came, nothing scored yet, the die files not opened
    const open = (await bench.latestRuns(m.plantId, 1))[0]!;
    assert.equal(open.checked, null);
    const tryA = open.results["model-a"]!.tries.find((t) => t.refId === refs.none.id)!;
    assert.ok(!("error" in tryA.answer) && tryA.answer.blank && tryA.answer.features.includes("חור ידית אובלי") && tryA.at && !("score" in tryA), JSON.stringify(tryA).slice(0, 300));

    const done = await bench.finishRun(m.plantId, run.id);
    assert.ok(done.checked, "stage 2 ran");
    assert.deepEqual(done.checked!.lines.map((l) => l.model), ["model-a", "model-b"]);
    assert.equal(done.checked!.winner, "model-a");
    assert.ok(done.checked!.lines[0]!.score > 95, JSON.stringify(done.checked!.lines[0]));
    assert.equal(done.checked!.lines[1]!.styleOk, 2, "model-b called the tray that is none of the styles a crash-lock box");
    assert.deepEqual([done.best, done.chosen, done.switched], ["model-a", "model-a", true]);
    assert.equal(done.checked!.truths[refs.none.id]!.style, "none");
    assert.match(done.note, /נבחר model-a/);
    // each model's SKILL: model-b is told what it missed, with the parts the winner listed for that blank
    const skillB = (await bench.getSkill(m.plantId, "model-b"))!;
    assert.match(skillB.notes.join(" "), /none of the styles was answered as crash/);
    assert.match(skillB.notes.join(" "), /חור ידית אובלי/);
    assert.deepEqual((await bench.getSkill(m.plantId, "model-a"))!.notes, []);
    assert.ok(done.checked!.skills["model-b"]!.summary.some((s) => /מתבלבל/.test(s)), JSON.stringify(done.checked!.skills["model-b"]));

    // the die tool's photo button asks the chosen model, with its SKILL
    const asked: Seen = [];
    const orig = globalThis.fetch;
    globalThis.fetch = fakeAi({ "model-a": RIGHT }, asked);
    try {
      const r = must(await die.diePhoto({ images: [{ type: "image/jpeg", data: STE_IMG }] } as never));
      assert.ok(r.kind === "ok" && r.known && r.style === "ste");
    } finally {
      globalThis.fetch = orig;
    }
    assert.deepEqual(asked.map((x) => x.model), ["model-a"]);
  } finally {
    delete process.env.AI_PHOTO_MODELS;
  }
});

test("the SKILL goes with the model: its notes into its prompt, its constant size miss corrected by the system (the model's own numbers kept)", async () => {
  const { plantId } = await plant();
  await bench.setPhotoModel(plantId, "model-a", "manual");
  const skill = { model: "model-a", learnedAt: "2026-10-20T12:00:00.000Z", notes: ["A blank that is ste was answered as rte, by the die maker's file."], summary: [], repeats: 2, timeoutMs: null, size: { kind: "scale", factor: 1.05 } };
  await raw(`insert into ai_photo_skills (plant_id, model, skill) values ($1, $2, $3::jsonb)`, [plantId, "model-a", JSON.stringify(skill)]);
  const asked: Seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = fakeAi({ "model-a": { none: STE_RIGHT, ste: answer({ ...STE_RIGHT, L: 84, W: 42, D: 126 }) } }, asked);
  try {
    const r = must(await die.diePhoto({ images: [{ type: "image/jpeg", data: STE_IMG }] } as never));
    assert.ok(r.kind === "ok" && r.known, JSON.stringify(r));
    if (r.kind !== "ok") return;
    assert.deepEqual([r.L, r.W, r.D], [80, 40, 120], "84 / 42 / 126 is 5% over, as this model always is");
    assert.deepEqual(r.corrected.map((c) => [c.key, c.from, c.to]), [["L", 84, 80], ["W", 42, 40], ["D", 126, 120]]);
  } finally {
    globalThis.fetch = orig;
  }
  assert.match(asked[0]!.prompt, /Notes for you from earlier checks of your own answers against the die makers' files/);
  assert.match(asked[0]!.prompt, /was answered as rte/);
});

test("shorter waits: the same model, photo, prompt and SKILL are not asked again; a stable model gets one try per photo", async () => {
  const { plantId } = await plant();
  process.env.AI_PHOTO_MODELS = "model-a";
  try {
    await addRefs(plantId);
    const seen: Seen = [];
    const fetcher = fakeAi({ "model-a": RIGHT }, seen);
    const first = await bench.startRun(plantId, "manual");
    await bench.runModel(plantId, first.id, "model-a", fetcher);
    assert.equal(seen.length, 4);
    // learned: model-a has no notes and no size miss — the next run asks nothing new
    await bench.finishRun(plantId, first.id);
    const again = await bench.startRun(plantId, "manual");
    const r = await bench.runModel(plantId, again.id, "model-a", fetcher);
    assert.deepEqual([seen.length, r.cached, r.answers], [4, 4, 4], "every answer from before");
    // a SKILL that says 'stable — one try' and gives new notes: one new question per photo
    const skill = { ...(await bench.getSkill(plantId, "model-a"))!, repeats: 1, notes: ["Count the vent slots."] };
    await raw(`update ai_photo_skills set skill = $1::jsonb where plant_id = $2 and model = 'model-a'`, [JSON.stringify(skill), plantId]);
    const third = await bench.startRun(plantId, "manual");
    const r3 = await bench.runModel(plantId, third.id, "model-a", fetcher);
    assert.deepEqual([seen.length, r3.answers, r3.cached], [6, 2, 0]);
  } finally {
    delete process.env.AI_PHOTO_MODELS;
  }
});

test("switching: only when the winner is clearly better (3 points); a model the owner picked by hand stays — the comparison only recommends", async () => {
  const { plantId } = await plant();
  process.env.AI_PHOTO_MODELS = "model-a,model-b";
  try {
    must(await photo.addPhotoRef({ data: STE_IMG, type: "image/jpeg", expectStyle: "ste", die: { name: "STE.cf2", data: await dieFile("ste", STE) } } as never));
    // model-b reads every size 0.9% long: 2.7 points behind — ranked second, but not clearly worse; 15% long — clearly
    const off = (f: number) => answer({ ...STE_RIGHT, L: +(80 * f).toFixed(2), W: +(40 * f).toFixed(2), D: +(120 * f).toFixed(2) });
    const runWith = async (bAnswer: unknown) => {
      // the fake model-b answers differently each time here; a real model is asked again only when the photo, prompt or SKILL change
      await raw(`delete from ai_photo_answers where plant_id = $1`, [plantId]);
      const run = await bench.startRun(plantId, "manual");
      const fetcher = fakeAi({ "model-a": RIGHT, "model-b": { none: bAnswer, ste: bAnswer } });
      await bench.runModel(plantId, run.id, "model-a", fetcher);
      await bench.runModel(plantId, run.id, "model-b", fetcher);
      return bench.finishRun(plantId, run.id);
    };
    await bench.setPhotoModel(plantId, "model-b", "auto");
    const close = await runWith(off(1.009));
    assert.equal(close.checked!.lines[0]!.model, "model-a");
    assert.deepEqual([close.switched, close.chosen], [false, "model-b"], close.note);
    const clear = await runWith(off(1.15));
    assert.deepEqual([clear.switched, clear.chosen], [true, "model-a"], clear.note);
    await bench.setPhotoModel(plantId, "model-b", "manual");
    const manual = await runWith(off(1.15));
    assert.deepEqual([manual.switched, (await bench.currentPhotoModel(plantId)).model], [false, "model-b"]);
    assert.match(manual.note, /נבחר ידנית model-b; הקרוב ביותר לקבצי הסכין: model-a/);
  } finally {
    delete process.env.AI_PHOTO_MODELS;
  }
});

test("once a month by itself: on the 1st (Israel time) the nightly job starts a comparison and the first model answers; one model each night after; then the check against the files decides; photos without a die file are left out; other nights nothing", async () => {
  const { plantId } = await plant();
  process.env.AI_PHOTO_MODELS = "model-a,model-b";
  try {
    const fetcher = fakeAi({ "model-a": WRONG_ON_NONE, "model-b": RIGHT });
    const night = (day: string) => bench.nightlyPhotoBench(plantId, new Date(`${day}T20:45:00Z`), fetcher);
    must(await photo.addPhotoRef({ data: STE_IMG, type: "image/jpeg", expectStyle: "ste" } as never));
    assert.equal(await night("2026-11-01"), "אין תמונות בדיקה עם קובץ סכין");
    await raw(`delete from ai_photo_refs where plant_id = $1`, [plantId]);
    await addRefs(plantId);
    assert.equal(await night("2026-10-20"), "", "mid-month, nothing open");
    assert.equal(await night("2026-11-01"), "model-a: 4/4 תשובות");
    assert.equal(await night("2026-11-02"), "model-b: 4/4 תשובות");
    // the first comparison: the winner is recorded as the choice (instead of the default)
    assert.match(await night("2026-11-03"), /נבחר model-b/);
    assert.equal((await bench.currentPhotoModel(plantId)).model, "model-b");
    assert.equal(await night("2026-11-04"), "");
    const runs = await bench.latestRuns(plantId, 5);
    assert.deepEqual([runs.length, runs[0]!.trigger, Boolean(runs[0]!.finishedAt), Boolean(runs[0]!.checked)], [1, "monthly", true, true]);
  } finally {
    delete process.env.AI_PHOTO_MODELS;
  }
});

test("a night cut off in the middle (the function's 120 seconds): the model is already marked as started, so the next night moves on instead of repeating it all month; a late answer does not change a finished comparison", async () => {
  const { plantId } = await plant();
  process.env.AI_PHOTO_MODELS = "model-a,model-b";
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const never = (async () => {
    calls++;
    await gate;
    return reply(STE_RIGHT);
  }) as unknown as typeof fetch;
  try {
    await addRefs(plantId);
    const cut = bench.nightlyPhotoBench(plantId, new Date("2026-11-01T20:45:00Z"), never);
    while (calls < 4) await new Promise((r) => setTimeout(r, 5));
    const open = (await bench.latestRuns(plantId, 1))[0]!;
    assert.deepEqual([open.results["model-a"]?.answeredAt, open.results["model-a"]?.tries.length], [null, 0], "marked before any answer came");
    assert.match(await bench.nightlyPhotoBench(plantId, new Date("2026-11-02T20:45:00Z"), fakeAi({ "model-b": RIGHT })), /^model-b: 4\/4/);
    const decided = await bench.nightlyPhotoBench(plantId, new Date("2026-11-03T20:45:00Z"), fakeAi({}));
    assert.match(decided, /נבחר model-b/);
    assert.match(decided, /לא ענו: model-a/);
    release();
    await cut;
    const done = (await bench.latestRuns(plantId, 1))[0]!;
    assert.equal(done.results["model-a"]?.answeredAt, null, "an answer that comes after the decision does not change the finished comparison");
  } finally {
    release();
    delete process.env.AI_PHOTO_MODELS;
  }
});

test("only the owner: test photos and the comparison are refused to another manager; a test photo needs a real style or 'none'", async () => {
  await plant();
  fails(await photo.addPhotoRef({ data: NONE_IMG, type: "image/jpeg", expectStyle: "no-such-style" } as never), /הסגנון הנכון/);
  fails(await photo.addPhotoRef({ data: NONE_IMG, type: "application/pdf", expectStyle: "none" } as never), /JPEG/);
  const email = `prod-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "מנהל ייצור", email, password: "12345678", role: "manager", roles: ["production"] } as never));
  const other = ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
  asUser(other);
  fails(await photo.photoBenchState());
  fails(await photo.startPhotoBench());
  fails(await photo.attachPhotoRefDie({ id: "x", name: "a.cf2", data: "" } as never));
});
