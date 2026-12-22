// כפתור החזרה חוזר למסך שממנו באת (משתמש, 15.10.2026: מסך הבית → "אנשים" → ניהול; החזרה הובילה לתפריט הניהול)
import assert from "node:assert/strict";
import { test } from "node:test";
import { backPlan } from "@/lib/nav/back";
import { cameFrom, jumpTo, noteParent, parentOf, recordVisit, screenOf, trailAt, trailVisit, writeTrail, type Trail } from "@/lib/nav/trail";

const walk = (...hrefs: string[]) => hrefs.reduce<Trail>((t, h) => trailVisit(t, h), []);

test("trail: back goes to the screen you came from; a tab / filter on the same screen is not a step; going back is not a new step", () => {
  // מסך הבית → "אנשים" (ניהול, לשונית עובדים) → מעבר ללשונית מדפסות → חזרה = מסך הבית
  let t = walk("/", "/manage?tab=people", "/manage?tab=printers");
  assert.equal(cameFrom(t), "/");
  // תפריט הניהול → ניהול → מסך הזמנה → חזרה = הניהול, בלשונית שהייתה פתוחה
  t = walk("/", "/floor", "/manage?tab=people", "/order");
  assert.equal(cameFrom(t), "/manage?tab=people");
  t = trailVisit(t, "/manage?tab=people"); // החזרה עצמה
  assert.equal(cameFrom(t), "/floor", "and back again → the menu, then home");
  t = trailVisit(t, "/floor");
  assert.equal(cameFrom(t), "/");
  assert.equal(screenOf("/lookup?wo=245353"), "/lookup");
  assert.equal(screenOf("/queue/glue/"), "/queue/glue");
});

test("trail: entry from outside (a link / typed address) starts over — then the screen's fixed place; the login screen is not a step", () => {
  const t = trailVisit(walk("/", "/floor"), "/manage", true);
  assert.deepEqual(t, ["/manage"]);
  assert.equal(cameFrom(t), null);
  assert.deepEqual(trailVisit(["/"], "/login"), ["/"]);
  assert.equal(walk(...Array.from({ length: 50 }, (_, i) => `/ship/${i}`)).length, 30, "kept short");
});

test("trail (owner 3.11): a job card in the lookup is a step of its own, a filter is not; after a press nothing is left behind, so the next press goes by the screen's fixed place", () => {
  let t = walk("/floor", "/lookup?q=a", "/lookup?q=a&wo=1");
  assert.equal(cameFrom(t), "/lookup?q=a", "back closes the card, the search stays");
  assert.equal(cameFrom(walk("/lookup?wo=1", "/lookup?wo=2")), "/lookup?wo=1", "a card opened from a card");
  t = trailVisit(t, "/lookup?q=a");
  assert.equal(cameFrom(t), "/floor", "the results button is not a new step");
  assert.equal(cameFrom(walk("/floor", "/lookup?q=a", "/lookup?q=b")), "/floor");
  // הלחיצה מרוקנת את המסלול (Shell): הנחיתה מתחילה מחדש
  t = trailVisit([], "/lookup?q=a");
  assert.equal(backPlan({ cameFrom: cameFrom(t), backTo: "/floor", canGoBack: true }), "target");
  t = trailVisit(trailVisit([], "/floor"), "/release");
  assert.equal(cameFrom(t), "/floor", "and a new action counts again");
});

test("trail (owner 3.11, after the review): a jump by the menu is always a step; a replace takes the place of the top; closing a card from a link leaves the list in its place; each /hash action is a step", () => {
  // Today → שאילתא → «היום» בתפריט: יש לאן לחזור
  let t = walk("/floor", "/lookup?q=x");
  t = trailVisit(t, "/floor", false, "jump");
  assert.equal(cameFrom(t), "/lookup?q=x");
  // שני מסכים הלוך וחזור בתפריט, או בקישור על המסך: האחרון שהיית בו
  t = trailVisit(walk("/floor", "/release", "/lookup"), "/release", false, "jump");
  assert.equal(cameFrom(t), "/lookup");
  // שני פריטים של ‎/manage‎ בתפריט: מעבר מכוון גם באותו מסך; לשונית בתוך המסך — לא
  t = trailVisit(walk("/floor", "/manage?tab=inbox"), "/manage?tab=price", false, "jump");
  assert.equal(cameFrom(t), "/manage?tab=inbox");
  assert.equal(cameFrom(walk("/floor", "/manage?tab=inbox", "/manage?tab=price")), "/floor");
  // חיפוש למעלה מכרטיס: הכרטיס נשמר, והפקע הבאה נפתחת במקום הרשימה
  t = trailVisit(walk("/floor", "/lookup?q=1&wo=a"), "/lookup?q=2", false, "jump");
  t = trailVisit(t, "/lookup?q=2&wo=b", false, "replace");
  assert.equal(cameFrom(t), "/lookup?q=1&wo=a");
  // יציאה מהקוד (אישור בניתוב → השחרור) ו"אחורה" של הדפדפן — לא צעד
  assert.equal(cameFrom(walk("/floor", "/release", "/route/1", "/release?wo=1")), "/floor");
  assert.deepEqual(trailVisit(["/hash", "/hash?v=customers", "/hash?v=reports"], "/hash?v=customers", false, "back"), ["/hash", "/hash?v=customers"]);
  // "/" שהחזיר לאותו מסך: לא שני עותקים, והלחיצה הבאה לא מתה
  assert.deepEqual(trailVisit(walk("/queue/print?machineId=m", "/"), "/queue/print?machineId=m", false, "replace"), ["/queue/print?machineId=m"]);
  // "/" שמעביר הלאה לא נשאר במסלול, ומה שלפניו נשמר
  t = trailVisit(walk("/queue/print", "/station/1", "/"), "/floor", false, "replace");
  assert.deepEqual(t, ["/queue/print", "/station/1", "/floor"]);
  assert.deepEqual(trailVisit(trailVisit([], "/"), "/floor", false, "replace"), ["/floor"]);
  // פקע מדויקת שנפתחה מעצמה ממסך אחר: החזרה לאותו מסך, לא לרשימה שלא ראית
  t = trailVisit(walk("/brief", "/lookup?q=245353"), "/lookup?q=245353&wo=1", false, "replace");
  assert.equal(cameFrom(t), "/brief");
  // כרטיס מקישור ← "תוצאות": החזרה יורדת, לא פותחת אותו שוב
  t = trailVisit(walk("/lookup?wo=1"), "/lookup");
  assert.deepEqual(t, ["/lookup"]);
  t = trailVisit(walk("/brief", "/lookup?q=245353&wo=1"), "/lookup?q=245353");
  assert.equal(cameFrom(t), "/brief");
  // מרשימה לכרטיס אחר: כן צעד
  assert.equal(cameFrom(walk("/lookup", "/lookup?wo=2")), "/lookup");
  // דוחות חשבשבת
  t = walk("/floor", "/hash", "/hash?v=customers", "/hash?v=customer&key=1");
  assert.equal(cameFrom(t), "/hash?v=customers");
  // הלוך וחזור בתוך המסך: הפעולה האחרונה, כמו "פעולה אחורה"
  assert.equal(cameFrom(walk("/hash", "/hash?v=customers", "/hash?v=reports", "/hash?v=customers")), "/hash?v=reports");
  assert.equal(cameFrom(walk("/lookup?wo=a", "/lookup?wo=b", "/lookup?wo=a")), "/lookup?wo=b");
  // בית הדוחות — אותו מסך עם ובלי ‎v=home‎
  assert.deepEqual(walk("/hash", "/hash?v=home"), ["/hash?v=home"]);
});

test("trail at the press (owner 3.11): what was recorded is what the press reads, by the place in the browser's history; a replace by an inner tab doesn't drop a jump", () => {
  const store = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  try {
    let at = 0;
    const push = (href: string, jump = false) => {
      if (jump) jumpTo(href);
      recordVisit(href, ++at);
    };
    const pressReads = (href: string) => cameFrom(trailAt(href, at));
    writeTrail([]);
    // שני פריטים של ‎/manage‎ בתפריט: בלחיצה עצמה הראשון עדיין שם
    push("/floor");
    push("/manage?tab=inbox", true);
    push("/manage?tab=price", true);
    assert.equal(pressReads("/manage?tab=price"), "/manage?tab=inbox");
    // לשונית בתוך המסך (החלפה בהיסטוריה): מעדכנת את הראש, לא מוחקת את הצעד
    recordVisit("/manage?tab=people", at);
    assert.equal(pressReads("/manage?tab=people"), "/manage?tab=inbox");
    // "אחורה" של הדפדפן: מקום נמוך יותר, גם בדוחות
    writeTrail([]);
    push("/hash");
    push("/hash?v=customers");
    push("/hash?v=reports");
    at -= 1;
    recordVisit("/hash?v=customers", at);
    assert.equal(pressReads("/hash?v=customers"), "/hash");
    // "אחורה" מעל מעבר מכוון באותו מסך, וניקוי חיפוש: לא שני עותקים, והלחיצה לא מתה
    writeTrail([]);
    push("/floor");
    push("/lookup?q=a", true);
    push("/lookup?q=b", true);
    at -= 1;
    recordVisit("/lookup?q=a", at);
    assert.deepEqual(trailAt("/lookup?q=a", at), ["/floor", "/lookup?q=a"]);
    assert.deepEqual(trailVisit(["/floor", "/lookup", "/lookup?q=abc"], "/lookup"), ["/floor", "/lookup"]);
    // ניווט מהקוד: למסך שמעל — יציאה; למסך אחר, גם אם הוא הקודם — פעולה קדימה
    noteParent("/route/1", "/release");
    noteParent("/open", "/floor");
    writeTrail([]);
    push("/floor");
    push("/release", true);
    push("/route/1", true);
    push("/release?wo=1");
    assert.equal(pressReads("/release?wo=1"), "/floor", "confirm on the route is an exit");
    writeTrail([]);
    push("/floor");
    push("/release", true);
    push("/open", true);
    push("/release?wo=1");
    assert.equal(pressReads("/release?wo=1"), "/open", "moving a line to release is forward");
    noteParent("/route/1", "");
    noteParent("/open", "");
    // סימון שלא הפך לניווט לא נשאר: מסך אחר מאפס אותו
    writeTrail([]);
    push("/floor");
    push("/release");
    jumpTo("/lookup");
    push("/route/1");
    push("/release?wo=1");
    assert.equal(pressReads("/release?wo=1"), "/floor", "the mark for /lookup did not reach this exit");
  } finally {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});

test("back plan: onBack wins, then where you came from, then the fixed place, then browser history", () => {
  assert.equal(backPlan({ onBack: () => {}, cameFrom: "/", backTo: "/floor", canGoBack: true }), "custom");
  assert.equal(backPlan({ cameFrom: "/", backTo: "/floor", canGoBack: true }), "came");
  assert.equal(backPlan({ cameFrom: null, backTo: "/floor", canGoBack: true }), "target");
});

test("leaving to the screen above without a click (owner 16.11, \"כפתור אחורה מעביר אותי ממסך 1 למסך 2\": the scan was loaded again, the phone's back loaded the delivery notes, and their arrow went back to the scan): the screen under it leaves the trail; a click up to it is still a step", () => {
  const store = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  try {
    assert.deepEqual(trailVisit(["/ship-scan"], "/ship", false, "up"), ["/ship"]);
    assert.deepEqual(trailVisit(["/", "/ship-scan"], "/ship?view=new", false, "up"), ["/", "/ship?view=new"]);
    assert.deepEqual(trailVisit(["/floor", "/ship", "/ship-scan"], "/ship", false, "up"), ["/floor", "/ship"]);
    // a click up is a step: Today from the lookup by the logo, back = the lookup (owner 3.11)
    assert.deepEqual(trailVisit(["/lookup"], "/floor", false, "jump"), ["/lookup", "/floor"]);
    // at the press, after a new page: the scan's place above is kept in the tab, not only in the page's memory
    noteParent("/ship-scan", "/ship");
    assert.equal(JSON.parse(store.get("gf-parents") ?? "{}")["/ship-scan"], "/ship");
    assert.equal(parentOf("/ship-scan"), "/ship");
    writeTrail(["/ship-scan"]);
    assert.equal(cameFrom(trailAt("/ship", 10_000)), null, "the notes' arrow goes down to Today, not to the scan");
    writeTrail(["/ship-scan"]);
    jumpTo("/ship");
    assert.equal(cameFrom(trailAt("/ship", 10_000)), "/ship-scan", "the scan's own link to the notes would be a step");
    jumpTo("");
  } finally {
    noteParent("/ship-scan", "");
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});
