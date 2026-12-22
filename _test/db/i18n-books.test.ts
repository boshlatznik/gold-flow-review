// הספרים (בעלים 2.11.2026: "מופיע בעברית במקום באנגלית", "WO Instructions"): הודעות עם משתנים מתורגמות, והמונחים אחידים
import assert from "node:assert/strict";
import { test } from "node:test";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";
import { loadBook, makeT, serverText } from "@/lib/i18n/t";
import { detailsText } from "@/lib/i18n/details";
import { combName } from "@/lib/mes/rules/comb-name";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";
import type { Book } from "@/lib/i18n/book";

const HEBREW = /[֐-׿]/;
// מה ש־palletName בשרת מחזיר: הפונקציה יושבת בקובץ שרת, ובבדיקה הזו די בנוסח
const palletName245 = "פקע 245353 · משטח 2";
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
const BOOKS: [string, Book][] = [["en", en], ["th", th], ["hi", hi]];

test("a server message with a variable is translated, a value inside it too, and a Hebrew station name becomes the station's name", async () => {
  await loadBook("en");
  const { server } = makeT("en");
  assert.equal(server("הפקע לא בתחנה פעילה"), en.server["הפקע לא בתחנה פעילה"], "a fixed message as before");
  assert.equal(server("משהו שלא בספר"), "משהו שלא בספר", "what the book does not know stays as it is");
  const book: Book = {
    ...en,
    centers: { uv: "UV", print: "Printing" },
    server: { "{name} ריק": "{name} is empty", "{name} עדיין ב{station}": "{name} is still at {station}", "משטח {n}": "Pallet {n}", "הפקע {no} ריק מאוד": "WO {no} is very empty" },
  };
  assert.equal(serverText(book, "משטח 245353/2 ריק"), "Pallet 245353/2 is empty", "a value inside a value");
  assert.equal(serverText(book, "משטח 2 עדיין בהדפסה"), "Pallet 2 is still at Printing", "the station's name in the language");
  assert.equal(serverText(book, "הפקע 7 ריק מאוד"), "WO 7 is very empty", "the more specific message wins");
  assert.equal(serverText(book, "לקוח כלשהו ריק"), "לקוח כלשהו is empty", "a customer's name stays as entered");
  assert.equal(serverText(book, "(a.b) ריק"), "(a.b) is empty", "signs in a value are not read as a pattern");
});

test("a fixed value of a trait shows in the language; what is stored stays Hebrew and what the book does not know shows as entered", async () => {
  await loadBook("en");
  const { value } = makeT("en");
  assert.equal(value("ערך שאינו בספר"), "ערך שאינו בספר");
  for (const [word, text] of Object.entries(en.values)) assert.equal(value(word), text);
  assert.equal(makeT("he").value("כן"), "כן");
});

test("the joined details and the names the rules build read fully in the language; in Hebrew they stay as they are", async () => {
  await loadBook("en");
  const T = makeT("en");
  assert.equal(detailsText("הדבקה: הקמה", T), en.ui["st.spGlue"].replace("{v}", en.values["הקמה"]!), "no Hebrew left in the glue part");
  assert.equal(detailsText("הערה חופשית · הדבקה: הקמה", T).split(" · ")[0], "הערה חופשית", "what was typed stays as typed");
  assert.equal(detailsText("הדבקה: הקמה · שטאנץ · 300 גרם", makeT("he")), "הדבקה: הקמה · שטאנץ · 300 גרם");
  const name = combName([{ itemCode: "A", dueDate: "2026-11-01", dot: "DGLW1" }, { itemCode: "A", dueDate: "2026-11-02", dot: "DGLW1" }], "COMB/0010");
  assert.ok(!HEBREW.test(T.server(name)), `comb name: ${T.server(name)}`);
  assert.ok(!HEBREW.test(T.server(combName([{ itemCode: "A" }, { itemCode: "B" }], "COMB/0010"))), "mixed comb name");
  assert.ok(!HEBREW.test(T.server(`Dot163005${SIDE_B_MARK}`)), "side B mark");
  assert.ok(!HEBREW.test(T.server(palletName245)), "pallet name");
});

test("every book has every key, no Hebrew, the same {x} as the Hebrew source, and nothing left empty", () => {
  for (const [name, book] of BOOKS) {
    assert.deepEqual(Object.keys(book.ui).sort(), Object.keys(he).sort(), `${name}: ui keys`);
    for (const [key, text] of Object.entries(book.ui)) {
      assert.ok(text.trim() || !(he as Record<string, string>)[key]!.trim(), `${name} ${key} is empty`);
      assert.ok(!HEBREW.test(text), `${name} ${key} still has Hebrew: ${text}`);
      assert.deepEqual(holes(text), holes((he as Record<string, string>)[key]!), `${name} ${key}: variables`);
    }
    for (const section of ["centers", "traits", "moves", "server", "values"] as const) {
      assert.deepEqual(Object.keys(book[section]).sort(), Object.keys(en[section]).sort(), `${name}: ${section} keys`);
      for (const [key, text] of Object.entries(book[section])) {
        assert.ok(text.trim(), `${name} ${section} ${key} is empty`);
        assert.ok(!HEBREW.test(text), `${name} ${section} ${key} still has Hebrew: ${text}`);
        if (section === "server") assert.deepEqual(holes(text), holes(key), `${name} server "${key}": variables`);
      }
    }
  }
});

test("one word for one thing: a פקע is a WO (owner 2.11), a pallet sign is a pallet tag; the words a browser translation or an old draft would leave are not in the books", () => {
  const all = (book: Book) => Object.values(book.ui).concat(Object.values(book.server), Object.values(book.moves), Object.values(book.traits)).map((text) => text.replace(/\{\w+\}/g, ""));
  for (const text of all(en)) {
    assert.ok(!/\bjobs?\b/i.test(text), `en says "job": ${text}`);
    assert.ok(!/\b(sign|signs)\b(?![ -](in|out|up)\b)/i.test(text), `en says "sign" for a tag: ${text}`);
    assert.ok(!/cocoon|burst|depreciation/i.test(text), `en has a machine translation: ${text}`);
  }
  for (const text of all(hi)) assert.ok(!text.includes("जॉब"), `hi says "job": ${text}`);
  for (const key of ["st.jobInstr", "st.inquiry", "queue.colJob"] as const) {
    assert.match(en.ui[key], /\bWO\b/, `en ${key}`);
    assert.match(th.ui[key], /ใบสั่งงาน|WO/, `th ${key}`);
    assert.match(hi.ui[key], /WO|वर्क ऑर्डर/, `hi ${key}`);
  }
  assert.equal(en.ui["st.jobInstr"], "WO Instructions");
});
