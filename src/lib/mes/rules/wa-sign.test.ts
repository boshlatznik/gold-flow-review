import { test } from "node:test";
import assert from "node:assert/strict";
import { batchDue, GAP_REASON, inQuiet, maskedPhone, messageText, phoneTail, readPartial, waChat, waMeUrl, waMobile } from "./wa-sign.ts";

const at = (iso: string) => new Date(iso);

test("mobile numbers: Israeli mobiles only, normalised to 9725…", () => {
  assert.equal(waMobile("050-000-0000"), "972500000000");
  assert.equal(waMobile("+972 52 000 0000"), "972520000000");
  assert.equal(waMobile("00972540000000"), "972540000000");
  assert.equal(waMobile("03-0000000"), null, "a landline gets nothing");
  assert.equal(waMobile("+1 212 000 0000"), null, "stage A: no foreign numbers");
  assert.equal(waMobile(""), null);
  assert.equal(waChat("972500000000"), "972500000000@c.us");
  assert.equal(phoneTail("050-000-1234"), "1234");
  assert.equal(maskedPhone("1234"), "•••• 1234");
});

test("quiet hours: the night across midnight, and Shabbat from Friday 15:00 to Saturday 20:00 (Israel time)", () => {
  // 2026-12-02 is a Wednesday; Israel is UTC+2 in December
  assert.equal(inQuiet(at("2026-12-02T08:00:00Z"), "20:00", "07:00"), false, "10:00 on a Wednesday");
  assert.equal(inQuiet(at("2026-12-02T18:30:00Z"), "20:00", "07:00"), true, "20:30");
  assert.equal(inQuiet(at("2026-12-02T03:00:00Z"), "20:00", "07:00"), true, "05:00");
  assert.equal(inQuiet(at("2026-12-02T05:00:00Z"), "20:00", "07:00"), false, "07:00 sharp is open");
  });

test("Shabbat edges", () => {
  assert.equal(inQuiet(at("2026-12-04T11:00:00Z"), "20:00", "07:00"), false, "Friday 13:00");
  assert.equal(inQuiet(at("2026-12-04T13:00:00Z"), "20:00", "07:00"), true, "Friday 15:00");
  assert.equal(inQuiet(at("2026-12-05T12:00:00Z"), "20:00", "07:00"), true, "Saturday 14:00");
  assert.equal(inQuiet(at("2026-12-06T08:00:00Z"), "20:00", "07:00"), false, "Sunday 10:00");
});

test("batching: one message once the window after the last issue has passed", () => {
  const issued = at("2026-12-02T08:00:00Z");
  assert.equal(batchDue(issued, at("2026-12-02T08:09:00Z"), 10), false);
  assert.equal(batchDue(issued, at("2026-12-02T08:10:00Z"), 10), true);
  assert.equal(batchDue(issued, issued, 0), true);
});

test("the message: up to 5 numbers and 'ועוד N', the link, the expiry; no prices or quantities", () => {
  const he = messageText({ lang: "he", signer: "דנה", customer: "לקוח לדוגמה", docNos: ["M00231/26", "M00232/26", "M00233/26", "M00234/26", "M00235/26", "M00236/26", "M00237/26"], url: "https://x.test/w/abc", expires: at("2026-12-05T08:42:00Z") });
  assert.match(he, /ממתינות לחתימתך 7 תעודות של לקוח לדוגמה/);
  assert.match(he, /ועוד 2/);
  assert.match(he, /https:\/\/x\.test\/w\/abc/);
  assert.match(he, /בתוקף עד 05\.12 10:42/);
  const one = messageText({ lang: "en", signer: "Dana", customer: "Sample Ltd", docNos: ["M00231/26"], url: "u", expires: at("2026-12-05T08:42:00Z") });
  assert.match(one, /1 delivery note is waiting/);
});

test("partial quantity: 0 … sent with a reason; more than sent refused; all zero is not a signature", () => {
  const sent = [
    { lineId: "a", item: "GL-1", qty: 5000 },
    { lineId: "b", item: "GL-2", qty: 2000 },
  ];
  const ok = readPartial(sent, [{ lineId: "b", received: 1800, reason: "short" }]);
  assert.equal(ok.error, "");
  assert.deepEqual(ok.gaps.map((g) => [g.item, g.sent, g.received, g.reason]), [["GL-2", 2000, 1800, GAP_REASON.short]]);
  assert.equal(readPartial(sent, [{ lineId: "b", received: 2000, reason: "" }]).gaps.length, 0, "full quantity is no gap");
  assert.match(readPartial(sent, [{ lineId: "b", received: 2100, reason: "short" }]).error, /יותר ממה שנשלח/);
  assert.match(readPartial(sent, [{ lineId: "b", received: 10, reason: "" }]).error, /סיבה/);
  assert.match(readPartial(sent, [{ lineId: "zzz", received: 1, reason: "short" }]).error, /לא מוכרת/);
  assert.match(readPartial(sent, [{ lineId: "b", received: 1.5, reason: "short" }]).error, /לא תקינה/);
  const none = readPartial(sent, [
    { lineId: "a", received: 0, reason: "refused" },
    { lineId: "b", received: 0, reason: "refused" },
  ]);
  assert.equal(none.none, true);
  assert.ok(none.error);
});

test("wa.me link on the dispatch gaps panel (13.12 review): 00972 and +972 become one 972 prefix, a landline gets no link", () => {
  assert.equal(waMeUrl("050-000-0000"), "https://wa.me/972500000000");
  assert.equal(waMeUrl("00972540000000"), "https://wa.me/972540000000", "was wa.me/9720972540000000");
  assert.equal(waMeUrl("+972 52 000 0000"), "https://wa.me/972520000000");
  assert.equal(waMeUrl("03-0000000"), null, "was wa.me/97230000000, a landline");
  assert.equal(waMeUrl(""), null);
});
