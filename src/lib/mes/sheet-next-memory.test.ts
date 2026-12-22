import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberSheetNext, sheetStart } from "./sheet-next-memory.ts";

test("the next dialog starts where the last print in this page ended, not at the printer row loaded with the station (release-1209)", () => {
  const p = { id: "pr-sheet-1", next: 1 };
  assert.equal(sheetStart(p), 1, "nothing printed yet: the printer's own value");
  rememberSheetNext(p.id, 7);
  assert.equal(sheetStart(p), 7, "the station's list still says 1; the cells 1-6 are used");
  assert.equal(sheetStart({ id: "pr-other", next: 4 }), 4, "another printer keeps its own");
  rememberSheetNext(p.id, 0);
  assert.equal(sheetStart(p), 7, "a bad answer is ignored");
  assert.equal(sheetStart(null), 1);
});
