// הבעלים 16.12: "הנהג לא צריך להתעסק בכלים, זה אמור להיות קל לתפעול!". דף התחנה של הנהג (public/driver-app/home.html): כפתור ראשי אחד,
// וכל מה שאינו "נמסר" (פער, לא נמסר, מסירה חלקית, לחזור בסוף) בכפתור אחד "בעיה במסירה". השם במסך החתימה מתמלא לפי הפעם הקודמת.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const home = readFileSync("public/driver-app/home.html", "utf8");
const fn = (name) => {
  const start = home.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0, i = home.indexOf("{", start);
  for (; i < home.length; i++) { if (home[i] === "{") depth++; else if (home[i] === "}" && --depth === 0) break; }
  return home.slice(start, i + 1);
};

test("the stop page has one main button and one problem button; gap / missed / partial / skip are not on the page itself", () => {
  const page = fn("openStop");
  const noteStop = page.slice(page.indexOf("} else if (!x.done) {"));
  assert.match(noteStop, /"נמסר – לחתימה"/);
  assert.match(noteStop, /onclick="stopProblem\(' \+ i \+ '\)">בעיה במסירה/);
  for (const gone of ["docAction(", "partialStop(", "skipStop("]) assert.ok(!noteStop.includes(gone), `${gone} moved into "בעיה במסירה"`);
});

test("'בעיה במסירה' lists gap, missed, partial (when on) and come back later, and each runs its action", () => {
  const calls = [];
  const el = () => ({ style: {}, textContent: "", innerHTML: "", querySelectorAll: () => made });
  let made = [];
  const els = { pickDlg: el(), pickList: el(), pickTitle: el() };
  els.pickList.querySelectorAll = () => made;
  const run = (partial) => {
    const make = new Function("$", "stops", "esc", "docAction", "partialStop", "skipStop", "partialOn", `${fn("stopProblem")}; return stopProblem;`);
    const stopProblem = make((id) => els[id], () => [{ customer: "לקוח ח" }], (t) => t, (i, a) => calls.push(a), () => calls.push("partial"), () => calls.push("skip"), () => partial);
    stopProblem(0);
    const labels = [...els.pickList.innerHTML.matchAll(/>([^<]+)<\/button>/g)].map((m) => m[1]);
    made = labels.map(() => ({ onclick: null }));
    stopProblem(0);
    return labels;
  };
  assert.deepEqual(run(false), ["יש פער בכמות", "לא נמסר", "לחזור לתחנה הזאת בסוף"]);
  assert.equal(els.pickDlg.style.display, "flex");
  made.forEach((b) => b.onclick());
  assert.deepEqual(calls, ["gap", "missed", "skip"]);
  assert.equal(els.pickDlg.style.display, "none", "a tap closes the list");
  assert.deepEqual(run(true), ["יש פער בכמות", "לא נמסר", "מסירה חלקית", "לחזור לתחנה הזאת בסוף"]);
});

test("the sign pad opens with the name of the last signer at that customer, and remembers the new one", () => {
  const pad = fn("openPad");
  assert.match(pad, /name: lastSigner\(x\),/);
  assert.match(pad, /rememberSigner\(x, name\);/);
  const store = new Map();
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const make = new Function("localStorage", `${fn("signerKey")}; ${fn("lastSigner")}; ${fn("rememberSigner")}; return { lastSigner, rememberSigner };`);
  const { lastSigner, rememberSigner } = make(localStorage);
  assert.equal(lastSigner({ customer: "לקוח ח" }), "");
  rememberSigner({ customer: "לקוח ח" }, "אלי אוחנה");
  assert.equal(lastSigner({ customer: "לקוח ח" }), "אלי אוחנה");
  assert.equal(lastSigner({ customer: "לקוח אחר" }), "", "per customer");
});
