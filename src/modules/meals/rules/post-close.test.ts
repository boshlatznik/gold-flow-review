// Pure rules of the post-closing meals path (the owner 9.12.2026). Fake names and phones only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAction, classifyPostClose, mismatchOf, parseAddition, parseRestaurantCount, suggestionKey, writtenAfterClose } from "./post-close.ts";

const people = [
  { userId: "u-sarit", name: "שרית כהן" },
  { userId: "u-dana1", name: "דנה לוי" },
  { userId: "u-dana2", name: "דנה אברהם" },
  { userId: "u-lior", name: "ליאור בר" },
];

test("count: Hebrew variants with היום", () => {
  assert.equal(parseRestaurantCount("11 היום"), 11);
  assert.equal(parseRestaurantCount("היום 11"), 11);
  assert.equal(parseRestaurantCount("היום יש 11 מנות"), 11);
  assert.equal(parseRestaurantCount("11 מנות היום"), 11);
  assert.equal(parseRestaurantCount("סה״כ היום: 12"), 12);
  assert.equal(parseRestaurantCount("שלום, היום 9"), 9);
});

test("count: prices, times, dates and phone numbers are never a count", () => {
  assert.equal(parseRestaurantCount("היום 45 ₪"), null);
  assert.equal(parseRestaurantCount("היום 45 ש\"ח"), null);
  assert.equal(parseRestaurantCount("12:37 היום"), null);
  assert.equal(parseRestaurantCount("היום 8/12"), null);
  assert.equal(parseRestaurantCount("היום 08.12.2026"), null);
  assert.equal(parseRestaurantCount("להתקשר היום 050-000-0000"), null);
  assert.equal(parseRestaurantCount("היום 0500000000"), null);
  assert.equal(parseRestaurantCount("הלקוח צריך 11"), null, "no היום, no count");
  assert.equal(parseRestaurantCount("היום 10 ואולי 11"), null, "two different numbers: not a count");
  assert.equal(parseRestaurantCount("היום 0"), null);
  assert.equal(parseRestaurantCount("היום 4000"), null);
  assert.equal(parseRestaurantCount("בוקר טוב"), null);
});

test("addition: the 8.12 message of the owner", () => {
  const a = parseAddition("תוסיף גם לשרית שלא הספיקה להזמין. בגט שניצל, מעט חומוס, כרוב לבן. חציל מטוגן בצד, צ'יפס בצד", people);
  assert.ok(a);
  assert.equal(a.userId, "u-sarit");
  assert.equal(a.matched, true);
  assert.match(a.note, /^בגט שניצל, מעט חומוס/);
  assert.doesNotMatch(a.note, /הספיקה/);
});

test("addition: names, prefixes, free names, ambiguity", () => {
  assert.equal(parseAddition("תוסיף לליאור שניצל", people)?.userId, "u-lior", "as written");
  assert.equal(parseAddition("תוסיף לשרית כהן", people)?.userId, "u-sarit", "full name");
  assert.equal(parseAddition("בוט תרשום את שרית", people)?.userId, "u-sarit", "את");
  const amb = parseAddition("תוסיף לדנה פסטה", people);
  assert.equal(amb?.userId, "", "two Danas: never guessed");
  assert.equal(amb?.name, "דנה");
  assert.equal(amb?.matched, false);
  assert.equal(parseAddition("תוסיף לדנה לוי קציצות", people)?.userId, "u-dana1", "the full name settles it");
  const free = parseAddition("תוסיף לאורח בדוי סלט", people);
  assert.equal(free?.userId, "");
  assert.equal(free?.name, "אורח");
  assert.equal(parseAddition("תוסיף חומוס", people), null, "a dish, not a person");
  assert.equal(parseAddition("שרית אכלה", people), null, "no verb");
  assert.equal(parseAddition("בוט, לטיפולך ברישום", people), null);
});

const ctx = { restaurantChat: "rest@g.us", senderTrusted: false, people, cutoff: 11 * 60 };
const at = (hhmmUtc: string) => `2026-12-08T${hhmmUtc}:00Z`; // winter: Israel = UTC+2, so 09:03Z = 11:03
const msg = (body: string, over = {}) => ({ chat: "rest@g.us", fromMe: false, kind: "text", body, at: at("09:03"), ...over });

test("classification: add / ask / count / ignore", () => {
  const admin = { ...ctx, senderTrusted: true };
  const r = classifyPostClose(msg("תוסיף גם לשרית בגט"), admin);
  assert.equal(r.kind, "add");
  assert.equal(r.kind === "add" && r.addition.userId, "u-sarit");
  assert.equal(classifyPostClose(msg("בוט תוסיף גם לשרית בגט"), admin).kind, "add", "an explicit בוט from an admin");
  // not safe to write: a question, never a write
  assert.deepEqual(classifyPostClose(msg("תוסיף גם לשרית בגט"), ctx), { kind: "ignore", why: "not a count and not an addition" }, "a stranger without בוט: chatter");
  const stranger = classifyPostClose(msg("בוט תוסיף גם לשרית בגט"), ctx);
  assert.equal(stranger.kind === "ask" && stranger.why, "not-admin");
  const amb = classifyPostClose(msg("תוסיף לדנה פסטה"), admin);
  assert.equal(amb.kind === "ask" && amb.why, "ambiguous", "two Danas: asked, never guessed");
  const unknown = classifyPostClose(msg("תוסיף למחר את שרית"), admin);
  assert.equal(unknown.kind === "ask" && unknown.why, "unknown-name", "a word that is nobody in the plant: asked, not written (release-1209)");
  assert.equal(classifyPostClose(msg("תוסיף לכולם צ׳יפס"), admin).kind, "ask");
  const noName = classifyPostClose(msg("בוט תוסיף חומוס"), admin);
  assert.equal(noName.kind === "ask" && noName.why, "no-name");
  assert.equal(classifyPostClose(msg("בוט, לטיפולך ברישום"), admin).kind, "ignore", "no verb: nothing to ask");
  assert.deepEqual(classifyPostClose(msg("11 היום", { at: at("10:37") }), ctx), { kind: "count", count: 11 });
  assert.equal(classifyPostClose(msg("11 היום", { chat: "team@g.us" }), ctx).kind, "ignore", "a count counts only from the restaurant's group");
  assert.equal(classifyPostClose(msg("11 היום", { at: at("08:30") }), ctx).kind, "ignore", "before closing (10:30 Israel)");
  assert.equal(classifyPostClose(msg("11 היום", { fromMe: true }), ctx).kind, "ignore");
  assert.equal(classifyPostClose(msg("🤖 הודעה אוטומטית מבוט הארוחות\n✅ נרשם אחרי סגירה: תוסיף לשרית. 11 היום"), admin).kind, "ignore", "the bot's own text");
  assert.equal(classifyPostClose(msg("תודה רבה"), ctx).kind, "ignore");
  assert.equal(classifyPostClose(msg("11 היום", { kind: "image" }), ctx).kind, "ignore");
});

test("closing time uses the Israel clock (winter and summer)", () => {
  assert.equal(writtenAfterClose("2026-12-08T09:00:00Z", 660), true, "11:00 Israel (UTC+2)");
  assert.equal(writtenAfterClose("2026-12-08T08:59:00Z", 660), false);
  assert.equal(writtenAfterClose("2026-07-08T08:00:00Z", 660), true, "11:00 Israel (UTC+3)");
  assert.equal(writtenAfterClose("not a date", 660), false);
});

test("mismatch: decision and the check keys", () => {
  assert.deepEqual(mismatchOf({ restaurant: 11, system: 10 }), { state: "mismatch", restaurant: 11, system: 10 });
  assert.equal(mismatchOf({ restaurant: 10, system: 10 }).state, "match");
  assert.equal(mismatchOf({ restaurant: null, system: 10 }).state, "unknown");
  assert.notEqual(checkAction("match"), checkAction("mismatch"));
  assert.notEqual(checkAction("mismatch"), checkAction("mail"));
  assert.equal(suggestionKey("c", "m1"), suggestionKey("c", "m1"));
  assert.notEqual(suggestionKey("c", "m1"), suggestionKey("c", "m2"));
});
