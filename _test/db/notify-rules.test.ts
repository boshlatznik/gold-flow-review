// WhatsApp notifications to managers (the owner 2.12.2026; docs/specs/whatsapp-notify.md): the pure rules — quiet hours across midnight and on
// rest days, the rolling-hour limit and the digest, dedupe and flapping, escalation and reminders in awake minutes, reply parsing, the
// sender check and the message text. No database.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyLimits,
  cleanKinds,
  FAULT_KINDS,
  toggleKind,
  awakeMinutes,
  dailyMessage,
  DEFAULT_CATEGORIES,
  dedupeKey,
  digestDue,
  digestMessage,
  dueMessages,
  eventMessage,
  inQuiet,
  newCode,
  parseReply,
  phoneTail,
  pickEvent,
  reconcile,
  senderIsRecipient,
  DAILY_CAP_DEFAULT,
  DIGEST_AT_DEFAULT,
  READ_AFTER_MINUTES,
  isCategory,
  lateFacts,
  isHm,
  isNtfIdem,
  ntfIdem,
  testMessage,
  type CategorySettings,
  type EventForPlan,
  type RecipientForPlan,
  type SentForPlan,
} from "@/modules/notify/rules/notify";

/** Israel = UTC+2 in December. 2.12.2026 is a Wednesday, 4.12 a Friday */
const at = (hm: string, day = "2026-12-02") => new Date(`${day}T${hm}:00+02:00`);
const F = DEFAULT_CATEGORIES.fault;
const A = DEFAULT_CATEGORIES.approval;
const texts = (key: string, vars?: Record<string, string | number>) => (vars ? `${key}(${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(",")})` : key);

test("quiet hours: across midnight, a plain range, none when from = to, and rest days all day", () => {
  assert.equal(inQuiet(at("21:00"), F), true, "20:00–06:30: evening");
  assert.equal(inQuiet(at("05:00"), F), true, "20:00–06:30: early morning");
  assert.equal(inQuiet(at("10:00"), F), false);
  assert.equal(inQuiet(at("06:30"), F), false, "the end minute is awake");
  const day: CategorySettings = { ...F, quietFrom: "12:00", quietTo: "13:00" };
  assert.equal(inQuiet(at("12:30"), day), true);
  assert.equal(inQuiet(at("13:00"), day), false);
  assert.equal(inQuiet(at("03:00"), { ...F, quietFrom: "00:00", quietTo: "00:00" }), false, "equal = no quiet hours");
  assert.equal(inQuiet(at("10:00", "2026-12-04"), F), true, "Friday");
  assert.equal(inQuiet(at("10:00", "2026-12-04"), { ...F, quietWeekend: false }), false, "Friday with weekends off");
});

test("awake minutes skip the quiet time", () => {
  assert.equal(awakeMinutes(at("10:00"), at("11:00"), F), 60);
  assert.equal(awakeMinutes(at("19:30"), at("07:00", "2026-12-03"), F), 60, "30 before 20:00 + 30 after 06:30");
});

test("dedupe: the same kind and thing is one event; gone resolves; a quick return is the same event", () => {
  assert.equal(dedupeKey({ kind: "agentOffline", label: " GOLD-SERVER  " }), dedupeKey({ kind: "agentOffline", label: "gold-server" }));
  assert.notEqual(dedupeKey({ kind: "agentOffline", label: "A" }), dedupeKey({ kind: "printStuck", label: "A" }));
  const now = at("10:00");
  const ev = [
    { id: "e1", dedupeKey: dedupeKey({ kind: "agentOffline", label: "A" }), state: "open" as const, resolvedAt: null },
    { id: "e2", dedupeKey: dedupeKey({ kind: "printStuck", label: "P" }), state: "open" as const, resolvedAt: null },
    { id: "e3", dedupeKey: dedupeKey({ kind: "poDraft", label: "PO 1" }), state: "resolved" as const, resolvedAt: at("09:50").toISOString() },
    { id: "e4", dedupeKey: dedupeKey({ kind: "poDraft", label: "PO 2" }), state: "resolved" as const, resolvedAt: at("09:00").toISOString() },
  ];
  const r = reconcile(
    [
      { kind: "agentOffline", label: "A", href: "/x", ageMin: 40 },
      { kind: "poDraft", label: "PO 1", href: "/p", ageMin: 1 },
      { kind: "poDraft", label: "PO 2", href: "/p", ageMin: 1 },
      { kind: "agentOffline", label: "A", href: "/x", ageMin: 41 },
    ],
    ev,
    now,
  );
  assert.deepEqual(r.seen, ["e1"]);
  assert.deepEqual(r.gone, ["e2"]);
  assert.deepEqual(r.reopen, ["e3"], "resolved 10 minutes ago: the same event");
  assert.deepEqual(r.fresh.map((x) => x.obs.label), ["PO 2"], "resolved an hour ago: a new event");
});

const ev = (over: Partial<EventForPlan> = {}): EventForPlan => ({ id: "e1", category: "approval", kind: "poDraft", state: "open", openedAt: at("09:00").toISOString(), answeredAt: null, ...over });
const R = (memberId: string, level: RecipientForPlan["level"], category: RecipientForPlan["category"] = "approval", kinds: string[] = []): RecipientForPlan => ({ memberId, category, level, kinds });
const S = (memberId: string, phase: SentForPlan["phase"], hm: string, eventId = "e1"): SentForPlan => ({ eventId, memberId, phase, at: at(hm).toISOString() });

test("who gets an event: primaries at once, only their kinds; escalation after N awake minutes when nobody answered", () => {
  const rs = [R("liat", "primary"), R("uri", "escalation"), R("noa", "primary", "approval", ["draft"]), R("ido", "primary", "fault"), R("boss", "escalation2")];
  assert.deepEqual(dueMessages(ev(), rs, [], A, at("09:01")), [{ memberId: "liat", phase: "open" }], "noa only mail orders, ido only faults");
  const sent = [S("liat", "open", "09:01")];
  assert.deepEqual(dueMessages(ev(), rs, sent, A, at("09:30")), [], "not yet 60 minutes");
  assert.deepEqual(dueMessages(ev(), rs, sent, A, at("10:02")), [{ memberId: "uri", phase: "escalate1" }]);
  assert.deepEqual(dueMessages(ev({ answeredAt: at("09:40").toISOString() }), rs, sent, A, at("10:02")), [], "answered: no escalation");
  const sent2 = [...sent, S("uri", "escalate1", "10:02")];
  assert.deepEqual(dueMessages(ev(), rs, sent2, A, at("11:03")), [{ memberId: "boss", phase: "escalate2" }]);
  // the evening is quiet for approvals (18:00–07:30): a request sent at 17:30 escalates at 08:00 the next morning, not at 18:30
  const late = [S("liat", "open", "17:30")];
  assert.deepEqual(dueMessages(ev(), rs, late, A, at("19:00")), []);
  assert.deepEqual(dueMessages(ev(), rs, late, A, new Date("2026-12-03T08:01:00+02:00")), [{ memberId: "uri", phase: "escalate1" }]);
});

test("faults: a reminder after N awake minutes (at most 3), and 'back to normal' only to whoever got the opening", () => {
  const f = ev({ category: "fault", kind: "agentOffline" });
  const rs = [R("ido", "primary", "fault"), R("uri", "escalation", "fault")];
  const sent = [S("ido", "open", "08:00")];
  const due = dueMessages(f, rs, sent, { ...F, escalateAfterMin: 0 }, at("12:01"));
  assert.deepEqual(due, [{ memberId: "ido", phase: "reminder" }]);
  const three = [...sent, S("ido", "reminder", "08:10"), S("ido", "reminder", "08:20"), S("ido", "reminder", "08:30")];
  assert.deepEqual(dueMessages(f, rs, three, { ...F, escalateAfterMin: 0 }, at("16:00")), [], "three reminders is the end");
  assert.deepEqual(dueMessages(f, rs, sent, { ...F, escalateAfterMin: 0 }, at("12:01")).length, 1);
  assert.deepEqual(dueMessages({ ...f, state: "resolved" }, rs, sent, F, at("12:01")), [{ memberId: "ido", phase: "resolved" }]);
  assert.deepEqual(dueMessages({ ...f, state: "resolved" }, rs, [...sent, S("ido", "resolved", "12:01")], F, at("12:05")), [], "once");
  assert.deepEqual(dueMessages({ ...ev(), state: "resolved" }, [R("liat", "primary")], [S("liat", "open", "09:00")], A, at("12:01")), [], "an approval closes silently");
});

test("limits: quiet → hold; over the hour's room → singles then one digest; no room → hold", () => {
  const settings = DEFAULT_CATEGORIES;
  const c = (eventId: string, memberId = "ido") => ({ eventId, memberId, phase: "open" as const, category: "fault" as const });
  const six = ["1", "2", "3", "4", "5", "6"].map((x) => c(x));
  const d = applyLimits(six, {}, settings, at("10:00"));
  assert.deepEqual(d.map((x) => x.send), ["single", "single", "single", "digest", "digest", "digest"], "4 an hour: 3 single + 1 digest message");
  assert.deepEqual(applyLimits(six.slice(0, 2), { "ido|fault": 2 }, settings, at("10:00")).map((x) => x.send), ["single", "single"]);
  assert.deepEqual(applyLimits(six.slice(0, 3), { "ido|fault": 2 }, settings, at("10:00")).map((x) => x.send), ["single", "digest", "digest"]);
  assert.deepEqual(applyLimits(six.slice(0, 2), { "ido|fault": 4 }, settings, at("10:00")).map((x) => x.send), ["hold", "hold"]);
  assert.deepEqual(applyLimits(six.slice(0, 2), {}, settings, at("22:00")).map((x) => x.send), ["hold", "hold"], "quiet");
  assert.deepEqual(applyLimits([c("1", "a"), c("2", "b")], {}, settings, at("10:00")).map((x) => x.send), ["single", "single"], "per recipient");
});

test("daily summary: workdays only, from its hour for 3 hours, once", () => {
  assert.equal(digestDue(at("07:29"), "07:30", false), false);
  assert.equal(digestDue(at("07:30"), "07:30", false), true);
  assert.equal(digestDue(at("07:31"), "07:30", true), false);
  assert.equal(digestDue(at("11:00"), "07:30", false), false, "not hours late");
  assert.equal(digestDue(at("08:00", "2026-12-04"), "07:30", false), false, "Friday");
});

test("replies: a digit or a word, with or without a code; stop; anything else is unknown", () => {
  assert.deepEqual(parseReply("1"), { action: "ack", code: null, note: "" });
  assert.deepEqual(parseReply("1 K4P"), { action: "ack", code: "K4P", note: "" });
  assert.deepEqual(parseReply("#k4p 1"), { action: "ack", code: "K4P", note: "" });
  assert.deepEqual(parseReply("ראיתי מטפל עכשיו"), { action: "ack", code: null, note: "מטפל עכשיו" });
  assert.deepEqual(parseReply("Seen"), { action: "ack", code: null, note: "" });
  assert.deepEqual(parseReply("รับทราบ"), { action: "ack", code: null, note: "" });
  assert.deepEqual(parseReply("הפסק"), { action: "stop", code: null, note: "" });
  assert.deepEqual(parseReply("STOP"), { action: "stop", code: null, note: "" });
  assert.equal(parseReply("yes").action, "unknown", "a lower-case word is not a code");
  assert.equal(parseReply("yes").code, null);
  assert.equal(parseReply("2").action, "unknown", "approve / reject are not reply actions in stage A");
  assert.equal(parseReply("").action, "unknown");
});

test("which request a reply is for: the code, the only open one, or ask", () => {
  const open = [{ id: "a", code: "K4P" }, { id: "b", code: "A7K" }];
  assert.deepEqual(pickEvent(parseReply("1 A7K"), open), { event: open[1] });
  assert.deepEqual(pickEvent(parseReply("1"), open), { ask: open });
  assert.deepEqual(pickEvent(parseReply("1"), [open[0]!]), { event: open[0] });
  assert.deepEqual(pickEvent(parseReply("1 ZZZ"), open), { none: true });
  assert.deepEqual(pickEvent(parseReply("1"), []), { none: true });
});

test("the sender must be the recipient's own chat, not ours, and the same number", () => {
  const phone = "972500000101";
  assert.equal(senderIsRecipient({ chat: `${phone}@c.us`, fromMe: false, sender: "" }, phone), true);
  assert.equal(senderIsRecipient({ chat: `${phone}@c.us`, fromMe: false, sender: `${phone}@c.us` }, phone), true);
  assert.equal(senderIsRecipient({ chat: `${phone}@c.us`, fromMe: true, sender: "" }, phone), false, "our own message");
  assert.equal(senderIsRecipient({ chat: "972500000999@c.us", fromMe: false, sender: "" }, phone), false, "another chat");
  assert.equal(senderIsRecipient({ chat: `${phone}@c.us`, fromMe: false, sender: "972500000999" }, phone), false, "another sender");
  assert.equal(senderIsRecipient({ chat: "120363000@g.us", fromMe: false, sender: phone }, phone), false, "a group");
  assert.equal(senderIsRecipient({ chat: `${phone}@c.us`, fromMe: false, sender: "" }, null), false, "no phone");
  assert.equal(phoneTail("972500000101@c.us"), "0101");
});

test("codes: 3 characters, no look-alikes, never one in use", () => {
  let i = 0;
  const seq = [0, 0, 0, 0, 0, 1];
  const code = newCode(new Set(["AAA"]), () => (seq[i++ % seq.length]! + 0.01) / 31);
  assert.equal(code, "AAB");
  for (let n = 0; n < 200; n++) assert.match(newCode(new Set()), /^[A-HJ-NP-Z2-9]{3}$/);
  // never digits only (a bare "234" is not read as a code): a run of digit draws is skipped, and the code a bare reply sends back is its own
  let k = 0;
  const digitsFirst = [23, 24, 25, 0, 23, 24];
  const mixed = newCode(new Set(), () => (digitsFirst[k++ % digitsFirst.length]! + 0.01) / 31);
  assert.equal(mixed, "A23");
  assert.equal(parseReply(`1 ${mixed}`).code, mixed);
  for (let n = 0; n < 2000; n++) assert.doesNotMatch(newCode(new Set()), /^\d{3}$/);
});

test("message text: heading, what, age, the link and the options with the code; digest and the daily summary", () => {
  const e = { kind: "printStuck" as const, label: "Zebra pack", href: "/manage?tab=printers", ageMin: 18, code: "K4P", category: "fault" as const };
  const m = eventMessage(texts, e, "open", "https://example.test/");
  assert.match(m, /^🔔 GOLD FLOW · ntf\.cat\.fault\n/);
  assert.match(m, /ntf\.kind\.printStuck: Zebra pack/);
  assert.match(m, /ntf\.age\.min\(n=18\)/);
  assert.match(m, /https:\/\/example\.test\/manage\?tab=printers/);
  assert.match(m, /ntf\.msg\.options · #K4P$/);
  assert.match(eventMessage(texts, e, "escalate1", "https://x", "Liat"), /ntf\.msg\.escalated\(who=Liat\)/);
  assert.doesNotMatch(eventMessage(texts, e, "resolved", "https://x"), /#K4P/, "back to normal needs no answer");
  const dg = digestMessage(texts, "fault", [e, { ...e, label: "Other", code: "A7K" }], "https://x");
  assert.match(dg, /ntf\.msg\.more\(n=2\)/);
  assert.match(dg, /Other · #A7K/);
  const daily = dailyMessage(texts, "2026-12-02", { faults: [e], approvals: [], late: { count: 4, worst: ["192893 · 3"] } }, "https://x");
  assert.match(daily, /ntf\.cat\.digest · 02\.12\.2026/);
  assert.match(daily, /ntf\.daily\.faults\(n=1\)/);
  assert.match(daily, /ntf\.daily\.late\(n=4\)/);
  assert.match(dailyMessage(texts, "2026-12-02", { faults: [], approvals: [], late: { count: 0, worst: [] } }, "https://x"), /ntf\.daily\.clear/);
});

test("defaults and small helpers: off-hours defaults, inputs checked, the job key and the test text", () => {
  assert.equal(DAILY_CAP_DEFAULT, 150);
  assert.equal(DIGEST_AT_DEFAULT, "07:30");
  assert.equal(READ_AFTER_MINUTES, 60);
  assert.equal(isCategory("fault"), true);
  assert.equal(isCategory("restaurant"), false);
  assert.equal(isHm("07:30"), true);
  assert.equal(isHm("24:00"), false);
  assert.equal(isHm("7:30"), false);
  assert.equal(ntfIdem("s1"), "ntf:s1");
  assert.equal(isNtfIdem("ntf:s1"), true);
  assert.equal(isNtfIdem("wtest:bot-box:1"), false, "the meals worker test is not a notification");
  assert.equal(testMessage(texts, "08:12"), "🔔 GOLD FLOW · ntf.msg.test(time=08:12)");
});

test("kinds per cell: only kinds of the category, all chosen = none chosen, and the checkbox keeps the rest", () => {
  assert.deepEqual(cleanKinds("fault", ["draft", "printStuck", "printStuck", "nope"]), ["printStuck"], "an approval kind never sticks to a fault cell");
  assert.deepEqual(cleanKinds("fault", [...FAULT_KINDS]), [], "every kind = all");
  assert.deepEqual(cleanKinds("digest", ["printStuck"]), [], "the digest has no kinds");
  assert.deepEqual(toggleKind("approval", [], "draft"), ["poDraft", "noteDraft", "jobRelease", "noteDiff"], "untick one from 'all' keeps the others");
  assert.deepEqual(toggleKind("approval", ["poDraft"], "draft"), ["draft", "poDraft"]);
  assert.deepEqual(toggleKind("approval", ["draft"], "draft"), ["draft"], "the last one can't be unticked: it falls back to all, not to a cell that gets nothing");
  const only = [{ memberId: "m1", category: "fault" as const, level: "primary" as const, kinds: ["printStuck"] }];
  const ev = (kind: EventForPlan["kind"]): EventForPlan => ({ id: "e", kind, category: "fault", state: "open", openedAt: at("10:00").toISOString(), answeredAt: null } as EventForPlan);
  assert.deepEqual(dueMessages(ev("agentOffline"), only, [], F, at("10:01")), [], "agentOffline doesn't reach a printStuck-only cell");
  assert.equal(dueMessages(ev("printStuck"), only, [], F, at("10:01")).length, 1);
});

test("late jobs in the daily summary: the count, and the worst three as 'woNo · customer · N days'", () => {
  const t = (k: string, v?: Record<string, string | number>) => (v ? `${k}:${JSON.stringify(v)}` : k);
  const f = lateFacts(t, {
    count: 5,
    rows: [
      { woNo: "100", customer: "A", daysLate: 2 },
      { woNo: "101", customer: "B", daysLate: 9 },
      { woNo: "102", customer: "", daysLate: 4 },
      { woNo: "103", customer: "D", daysLate: 1 },
    ],
  });
  assert.equal(f.count, 5, "the count is the board's, not the rows'");
  assert.deepEqual(f.worst, ['101 · B · ntf.age.days:{"n":9}', '102 · ntf.age.days:{"n":4}', '100 · A · ntf.age.days:{"n":2}'], "worst first, three, no empty customer");
  const msg = dailyMessage(t, "2026-12-02", { faults: [], approvals: [], late: f }, "https://x");
  assert.match(msg, /ntf\.daily\.late:\{"n":5\}/);
  assert.match(msg, /• 101 · B/);
  assert.doesNotMatch(msg, /ntf\.daily\.clear/);
  assert.deepEqual(lateFacts(t, { count: 0, rows: [] }), { count: 0, worst: [] });
});
