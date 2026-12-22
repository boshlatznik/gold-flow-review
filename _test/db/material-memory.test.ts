// הזיכרון של התיקונים (בעלים 30.11: "אין לולאת למידה בין התמונה של העובד שאינה מזוהה לפעמים, לבין מה שבפועל אמרתי שצריך")
// והזמנה חוזרת של העובד ("דף הזמנה חוזרת נוח, משופר"). כללים בלבד, בלי מסד; הזרימה המלאה ב־material-item.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { accuracyPct, closestCases, hintLine, recall, type MemoryCase } from "@/lib/mes/rules/material-memory";
import { searchRows, workerOrder } from "@/lib/mes/rules/material-reorder";

const glue: MemoryCase = {
  requestId: "r1",
  centerId: "die",
  name: "דבק",
  label: { product: "EUKALIN 4197 DD 240", manufacturer: "EUKALIN", codes: ["130196"] },
  guess: "DBK",
  decided: "MIT429",
  at: "2026-11-20 10:00:00+00",
};

test("memory, sure: the same label in another spelling, the same sticker code, or the decided item key printed on the label answers with what the person decided", () => {
  assert.deepEqual(recall({ product: "Eukalin 4197DD 240", manufacturer: "", codes: [] }, [glue]), { key: "MIT429", how: "text", sure: true, from: [glue] }, "the same text, spaces and case aside");
  const code = recall({ product: "4197", manufacturer: "", codes: ["130-196"] }, [glue]);
  assert.equal(code?.key, "MIT429");
  assert.equal(code?.how, "code", "the sticker, written with a dash");
  assert.equal(code?.sure, true);
  const key = recall({ product: "", manufacturer: "", codes: ["MIT-429"] }, [glue]);
  assert.equal(key?.how, "item");
  assert.equal(key?.sure, true);
});

test("memory never answers against the label: another product number on the same sticker (the real 130196 on 4514 and on 4197), a different product, or no label", () => {
  assert.equal(recall({ product: "EUKALIN 4514 extra", manufacturer: "EUKALIN", codes: ["130196"] }, [glue]), null, "4514 is not 4197, though the sticker is shared");
  assert.equal(recall({ product: "EUKALIN 7185 VL 100", manufacturer: "EUKALIN", codes: [] }, [glue]), null);
  assert.equal(recall({ product: "סכין יפני", manufacturer: "OLFA", codes: [] }, [glue]), null);
  assert.equal(recall(null, [glue]), null);
  assert.equal(recall({ product: "", manufacturer: "", codes: [] }, [glue]), null);
  assert.equal(recall({ product: "Eukalin 4197DD 240", manufacturer: "", codes: [] }, [{ ...glue, decided: "" }]), null, "a case nobody decided is not memory");
  // מספר אחר באותו "4197" של יצרן אחר: לא קוד משותף
  assert.equal(recall({ product: "HENKEL 4197", manufacturer: "HENKEL", codes: [] }, [glue]), null);
});

test("memory, near: most words and numbers shared answers without AI but stays to check; people who decided differently leave it to the AI, with both cases as hints", () => {
  const near = recall({ product: "EUKALIN 4197 DD 240 LIQUID", manufacturer: "EUKALIN", codes: [] }, [glue]);
  assert.deepEqual([near?.key, near?.how, near?.sure], ["MIT429", "near", false]);

  const other: MemoryCase = { ...glue, requestId: "r2", decided: "MIT410", guess: "", at: "2026-11-25 10:00:00+00" };
  assert.equal(recall({ product: "", manufacturer: "", codes: ["130196"] }, [glue, other]), null, "two decisions on the same sticker");
  const hints = closestCases({ product: "", manufacturer: "", codes: ["130196"] }, [glue, other, { ...glue, requestId: "r3", label: { product: "סכין", manufacturer: "OLFA", codes: [] } }]);
  assert.deepEqual(hints.map((c) => c.requestId), ["r2", "r1"], "the newest first, and a case with nothing shared is not sent");
  assert.equal(hintLine(glue), "Label: EUKALIN 4197 DD 240 · EUKALIN · 130196 → a person chose MIT429 (the system had guessed DBK)");
  assert.equal(hintLine(other), "Label: EUKALIN 4197 DD 240 · EUKALIN · 130196 → a person chose MIT410");

  // בטוח מנצח קרוב שסותר אותו
  const nearOther: MemoryCase = { ...glue, requestId: "r4", decided: "X1", label: { product: "EUKALIN 4197 DD 240 LIQUID", manufacturer: "EUKALIN", codes: [] } };
  assert.equal(recall({ product: "EUKALIN 4197 DD 240", manufacturer: "", codes: [] }, [glue, nearOther])?.key, "MIT429");
});

test("the accuracy number: identified without a correction, out of all requests; nothing when there were none", () => {
  assert.equal(accuracyPct({ total: 3, accurate: 1 }), 33);
  assert.equal(accuracyPct({ total: 4, accurate: 4 }), 100);
  assert.equal(accuracyPct({ total: 0, accurate: 0 }), null);
});

test("the worker's repeat order: what he asked for himself first (newest first), then what the station asked for, then the rest by name; search by name or item code in any spelling", () => {
  const rows = [
    { id: "a", name: "סרט הדבקה", itemKey: "", lastAt: "2026-11-28", mineAt: "" },
    { id: "b", name: "להבים לסכין יפני", itemKey: "OLF-12", lastAt: "2026-11-20", mineAt: "2026-11-20" },
    { id: "c", name: "דבק", itemKey: "MIT429", lastAt: "2026-11-27", mineAt: "2026-11-27" },
    { id: "d", name: "אתנול", itemKey: "", lastAt: "", mineAt: "" },
    { id: "e", name: "בד ניקוי", itemKey: "", lastAt: "", mineAt: "" },
  ];
  assert.deepEqual(workerOrder(rows).map((r) => r.id), ["c", "b", "a", "d", "e"]);
  assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c", "d", "e"], "the list itself is not changed");
  assert.deepEqual(searchRows(rows, "mit 429").map((r) => r.id), ["c"], "the code, with a space");
  assert.deepEqual(searchRows(rows, "olf12").map((r) => r.id), ["b"]);
  assert.deepEqual(searchRows(rows, "סכין").map((r) => r.id), ["b"], "a word of the name");
  assert.deepEqual(searchRows(rows, "להבים יפני").map((r) => r.id), ["b"], "every word, in any order");
  assert.deepEqual(searchRows(rows, "דֶּבֶק").map((r) => r.id), ["a", "c"], "vowel marks aside, and inside a word (הדבקה)");
  assert.equal(searchRows(rows, "  ").length, 5);
  assert.equal(searchRows(rows, "צבע").length, 0);
});
