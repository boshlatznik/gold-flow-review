// תשובה של AI נבדקת מול המילים (בעלים 1.11.2026: "תמשיך לבדוק ולתקן עד 100%"). בדיקה חיה על האתר, עם AI אמיתי: הכללים 60 מ־60, מסלול ה־AI 16 שגיאות מ־90.
// כל מקרה כאן הוא כשל מהסיבוב החי, בשמות אחרים. בסוף: AI שטועה בכוונה בכל דרך — ואף דוח שהמילים לא ביקשו לא נפתח.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { HashIntent } from "@/lib/mes/rules/hash-intent";
import { agentGazetteer, agentReport, buildGazetteer, customerVariants, learnTemplate, localIntent, matchAgents, NO_REPORT, parseRequest, pickListed, quickTarget, refuseRequest, scanRequest, vetAnswer } from "@/lib/mes/rules/hash-intent-index";
import { readNumber, spokenCodes, spokenNumbers } from "@/lib/mes/rules/hash-intent-speech";
import { DOC_GROUP_IDS } from "@/lib/mes/rules/hash-query";

/** יום רביעי באמצע החודש: היום, השבוע והחודש הם טווחים שונים */
const TODAY = "2026-11-18";
const list = buildGazetteer([
  { key: "71128", name: "קרמיקה יפו", city: "" },
  { key: "71826", name: 'חוגים ושות בע"מ', city: "" },
  { key: "71615", name: "מעדני הצפון", city: "" },
  { key: "12300", name: "נייר דרום", city: "" },
]);
const ai = (o: Partial<HashIntent>): HashIntent => ({ report: "unclear", group: null, from: null, to: null, customer: null, item: null, query: null, tab: null, explanation: "", ...o });
const pick = (i: HashIntent) => Object.fromEntries(Object.entries(i).filter(([k, v]) => v !== null && k !== "explanation"));

test("sales by agent (owner 5.11: 'תייצר דוח מכירות לסוכן'): the words give the agent, the document and the period; nothing is invented", () => {
  const opens = (text: string) => {
    const r = agentReport(text, TODAY);
    assert.ok(r && "search" in r, text);
    return r.search;
  };
  const year = { from: "2026-01-01", to: TODAY };
  // the owner's sentence, with another name
  assert.deepEqual(opens("הפקת דוח חשבוניות של סוכנת דנה - מ 1 לינואר עד היום"), { v: "agentSales", name: "דנה", group: "invoices", ...year });
  assert.deepEqual(opens("חשבוניות של הסוכן משה לוי בחודש שעבר"), { v: "agentSales", name: "משה לוי", group: "invoices", from: "2026-10-01", to: "2026-10-31" });
  assert.deepEqual(opens("דוח מכירות של הסוכנת רונית כהן השנה"), { v: "agentSales", name: "רונית כהן", group: "invoices", ...year });
  assert.deepEqual(opens("מה הסוכן דני מכר החודש"), { v: "agentSales", name: "דני", group: "invoices", from: "2026-11-01", to: TODAY }, "the verb isn't part of the name");
  assert.deepEqual(opens("מכירות דנה הסוכנת"), { v: "agentSales", name: "דנה", group: "invoices", ...year }, "the name before the word");
  assert.deepEqual(opens("דוח מכירות לסוכן 8"), { v: "agentSales", name: "8", group: "invoices", ...year }, "by the agent's number");
  // no period said: from January 1st, as for a customer's returns and credits
  assert.deepEqual(opens("ההזמנות של הסוכן משה"), { v: "agentSales", name: "משה", group: "orders", ...year });
  assert.deepEqual(opens("זיכויים של הסוכנת דנה"), { v: "agentSales", name: "דנה", group: "credits", ...year });
  assert.deepEqual(opens("חשבוניות של הסוכן דני 2025"), { v: "agentSales", name: "דני", group: "invoices", from: "2025-01-01", to: "2025-12-31" });
  // no name: the screen, to choose
  assert.deepEqual(opens("תייצר דוח מכירות לסוכן"), { v: "agentSales", group: "invoices", ...year });
  assert.deepEqual(opens("מכירות לפי סוכן"), { v: "agentSales", group: "invoices", ...year });
  // a name that is also a customer on the list is still the agent's: the list isn't read here
  assert.deepEqual(agentReport("חשבוניות של הסוכן קרמיקה יפו", TODAY), { search: { v: "agentSales", name: "קרמיקה יפו", group: "invoices", ...year }, explanation: "חשבוניות של הסוכן קרמיקה יפו · 1.1.26–18.11.26" });
  // a period the rules can't compute: the screen with no dates, and nothing runs by itself
  assert.deepEqual(opens("חשבוניות של הסוכן דני עד אוקטובר"), { v: "agentSales", name: "דני", group: "invoices" });
  // hasn't started
  assert.deepEqual(agentReport("חשבוניות של הסוכן דני בחודש הבא", TODAY), { message: "התקופה הזאת עוד לא התחילה" });
  // "מ 1 לינואר עד היום" is a period for a customer's report too; it read as today alone
  assert.deepEqual(scanRequest("חשבוניות מ 1 לינואר עד היום", TODAY).period, year);
  assert.deepEqual(scanRequest("חשבוניות מ-1 בינואר ועד היום", TODAY).period, year);
  assert.deepEqual(scanRequest("חשבוניות מ 5 למרץ 2025", TODAY).period, { from: "2025-03-05", to: TODAY });
  assert.deepEqual(pick(localIntent("חשבוניות מ 1 לינואר עד היום", TODAY)!), { report: "docs", group: "invoices", ...year });
  // the owner's verb is a request for a report, not an unknown word
  assert.deepEqual(pick(localIntent("הפקת דוח חשבוניות של השבוע שעבר", TODAY)!), { report: "docs", group: "invoices", from: "2026-11-08", to: "2026-11-14" });
  // the rules stay out of it: this never opens in the browser, where the owner isn't checked
  assert.equal(localIntent("הפקת דוח חשבוניות של סוכנת דנה - מ 1 לינואר עד היום", TODAY), null);
  assert.equal(quickTarget("חשבוניות של הסוכן משה לוי בחודש שעבר", TODAY, list), null);
  // anyone who isn't the owner: the message, and it says who may
  assert.equal(refuseRequest("הפקת דוח חשבוניות של סוכנת דנה - מ 1 לינואר עד היום", TODAY, list, true), NO_REPORT.agent);
  assert.match(NO_REPORT.agent, /לבעלים/);
  // the agent is context here: nothing to do with this report
  assert.equal(refuseRequest("הסוכן ביקש ממני את החשבוניות של החודש", TODAY, list, true), null);
});

test("sales by agent: an agent as background, or any other request around the word, isn't this report: from a round on older unseen requests, where 8 of 18 opened it wrongly", () => {
  const customers = buildGazetteer([{ key: "1", name: "הרי הגליל", city: "" }, { key: "2", name: "שי-טל הדפסות", city: "" }, { key: "3", name: "גיא פלסט", city: "" }]);
  for (const text of [
    "הסוכן שלנו בדרום התקשר ואמר שהלקוח כועס, תפתח לי את הכרטיס של הרי הגליל",
    "רונן הסוכן עומד עכשיו אצל הלקוח ומחכה, תביא לי מה שלחנו לשי-טל הדפסות אתמול",
    "הסוכן החדש התחיל היום ומבקש לדעת מי הלקוחות, תפתח לו את רשימת הלקוחות",
    "הסוכן מתלונן שכל הלקוחות מאחרים לשלם, תראה לי את הפיגורים",
    "הסוכן שואל איזה לקוחות הזמינו את SLV220",
    "תעביר את הרי הגליל לסוכן אחר",
    "איזה סוכן מכר הכי הרבה השנה",
    "אשמח לדעת מי הסוכן שהכניס לנו הכי הרבה הזמנות החודש",
    "כמה מכר הסוכן של הדרום החודש",
    "תראה עשיתי היום פגישה עם סוכן אחד ושכחתי אם שלחנו הצעות מחיר ברבעון האחרון אז תפתח לי את כולן ואני אבדוק",
    "כמה הסוכן איש ה־IT לשעבר חייב לנו",
    "הלקוחות לפי סוכן",
    "הלקוחות של הסוכן גיל",
    "הסוכן גיל",
  ]) assert.equal(agentReport(text, TODAY, null, customers), null, text);
  // these still get the fixed message: only the owner goes past it
  assert.equal(refuseRequest("הסוכן שלנו בדרום התקשר ואמר שהלקוח כועס, תפתח לי את הכרטיס של הרי הגליל", TODAY, customers, true), NO_REPORT.agent);
  // the owner goes on to what was really asked: ranking is its message, the rest reads on
  assert.equal(refuseRequest("איזה סוכן מכר הכי הרבה השנה", TODAY, customers, true, true), NO_REPORT.rank);
  assert.equal(refuseRequest("הסוכן שלנו בדרום התקשר ואמר שהלקוח כועס, תפתח לי את הכרטיס של הרי הגליל", TODAY, customers, true, true), null);
});

test("sales by agent: the name alone finds him, from the agents' index, with a sales or document word; a customer of that name wins", () => {
  const agents = agentGazetteer([{ no: 8, name: "דנה ברק" }, { no: 9, name: "רונית כהן" }, { no: 10, name: "חיים לוי" }, { no: 11, name: "חיים שרון" }, { no: 12, name: "גיא פרץ" }]);
  const customers = buildGazetteer([{ key: "1", name: "גיא פלסט", city: "" }, { key: "2", name: "הרי הגליל", city: "" }]);
  const opens = (text: string) => {
    const r = agentReport(text, TODAY, agents, customers);
    assert.ok(r && "search" in r, text);
    return r.search;
  };
  const year = { from: "2026-01-01", to: TODAY };
  assert.deepEqual(opens("כמה מכרה דנה השנה"), { v: "agentSales", agent: "8", group: "invoices", ...year });
  assert.deepEqual(opens("מכירות של דנה בינואר"), { v: "agentSales", agent: "8", group: "invoices", from: "2026-01-01", to: "2026-01-31" });
  assert.deepEqual(opens("מה מוכרת רונית"), { v: "agentSales", agent: "9", group: "invoices", ...year });
  assert.deepEqual(opens("דוח מכירות רונית כהן"), { v: "agentSales", agent: "9", group: "invoices", ...year });
  assert.deepEqual(opens("חשבוניות של דנה ברק בחודש שעבר"), { v: "agentSales", agent: "8", group: "invoices", from: "2026-10-01", to: "2026-10-31" });
  assert.deepEqual(opens("ההזמנות של רונית"), { v: "agentSales", agent: "9", group: "orders", ...year });
  // the word and the index together; several by that name: the screen asks which
  assert.deepEqual(opens("דוח מכירות של הסוכנת דנה"), { v: "agentSales", agent: "8", group: "invoices", ...year });
  assert.deepEqual(opens("כמה מכר חיים השנה"), { v: "agentSales", name: "חיים", group: "invoices", ...year });
  // the owner's own wordings from the request log, 5.11, with other names: since a month, and two documents at once
  assert.deepEqual(opens("תוציא דוח מכירות רונית מחודש ינואר 2026"), { v: "agentSales", agent: "9", group: "invoices", ...year });
  const two = agentReport("דוח חשבוניות + דוח הזמנות -בנפרד - - סוכנת רונית מ 1 לינואר 2026", TODAY, agents, customers);
  assert.deepEqual(two, { search: { v: "agentSales", agent: "9", group: "invoices", ...year }, explanation: "חשבוניות של הסוכן רונית כהן · 1.1.26–18.11.26 · הזמנות בכפתור שמעל הדוח" });
  assert.deepEqual(scanRequest("חשבוניות מחודש ספטמבר", TODAY).period, { from: "2026-09-01", to: TODAY });
  // a name that is both an agent and a customer, and the words don't settle it: asked, never guessed (owner 6.11). The word "סוכן" or the full name settles it
  const both = agentReport("חשבוניות של גיא", TODAY, agents, customers);
  assert.ok(both && "ask" in both);
  assert.deepEqual(both.options.map((o) => o.search), [
    { v: "agentSales", agent: "12", group: "invoices", ...year },
    { v: "reports", group: "invoices", ...year, key: "1" },
  ]);
  assert.deepEqual(opens("חשבוניות של גיא פרץ"), { v: "agentSales", agent: "12", group: "invoices", ...year });
  assert.equal(agentReport("כמה מכרנו להרי הגליל", TODAY, agents, customers), null);
  assert.deepEqual(opens("חשבוניות של הסוכן גיא"), { v: "agentSales", agent: "12", group: "invoices", ...year });
  // an agent's name with no sales or document word, or with another request: not this
  for (const text of ["דנה", "מה עם רונית", "החוב של דנה", "כמה דנה חייבת", "מי הלקוחות של דנה", "תשלח לרונית את החשבוניות", "כמה מכרנו החודש", "דוח מכירות החודש"]) assert.equal(agentReport(text, TODAY, agents, customers), null, text);
  // no index yet: the name alone is not recognised, and the AI reads it
  assert.equal(agentReport("כמה מכרה דנה השנה", TODAY, null, customers), null);
});

test("sales by agent, round 6.11 on 58 unseen wordings (written blind, before the fix: 0 wrong reports, 6 needless questions, 12 not read): the misses, with other names", () => {
  const agents = agentGazetteer([{ no: 31, name: "נועה שגיא" }, { no: 32, name: "תומר בכר" }, { no: 33, name: "סוכן א" }, { no: 34, name: "סוכן א אשכנזי" }]);
  const customers = buildGazetteer([{ key: "1", name: "תומר אריזות", city: "" }, { key: "2", name: "נועה טקסטיל", city: "" }]);
  const opens = (text: string) => {
    const r = agentReport(text, TODAY, agents, customers);
    assert.ok(r && "search" in r, text);
    return r.search;
  };
  const year = { from: "2026-01-01", to: TODAY };
  // a full agent name beats a customer who shares only the first word
  assert.deepEqual(opens("כמה מכר תומר בכר מתחילת השנה"), { v: "agentSales", agent: "32", group: "invoices", ...year });
  assert.deepEqual(opens("חשבוניות שהוציא תומר בכר אתמול"), { v: "agentSales", agent: "32", group: "invoices", from: "2026-11-17", to: "2026-11-17" });
  // only the first word, and a customer starts with it: asked
  for (const text of ["תומר מתחילת השנה", "נועה חשבוניות אוקטובר"]) assert.ok((agentReport(text, TODAY, agents, customers) as { ask?: string } | null)?.ask, text);
  // two agents by the first name: the screen asks which
  assert.deepEqual(opens("כמה מכר סוכן א החודש"), { v: "agentSales", name: "סוכן א", group: "invoices", from: "2026-11-01", to: TODAY });
  // an agent's number, also spoken, also right before the period
  assert.deepEqual(opens("סוכן 33 בספטמבר"), { v: "agentSales", name: "33", group: "invoices", from: "2026-09-01", to: "2026-09-30" });
  assert.deepEqual(opens("מה עשה סוכן 32 בספטמבר"), { v: "agentSales", name: "32", group: "invoices", from: "2026-09-01", to: "2026-09-30" });
  assert.deepEqual(opens("מכירות סוכן 31 בשלושת החודשים האחרונים"), { v: "agentSales", name: "31", group: "invoices", from: "2026-08-01", to: "2026-10-31" });
  assert.deepEqual(opens("סוכן שלושים ושלוש מתחילת השנה"), { v: "agentSales", name: "33", group: "invoices", ...year });
  assert.deepEqual(opens("סוכנת מספר שלושים ואחת הזמנות מתחילת השנה"), { v: "agentSales", name: "31", group: "orders", ...year });
  assert.deepEqual(opens("תביא נתונים של סוכן 32 על החודש הקודם"), { v: "agentSales", name: "32", group: "invoices", from: "2026-10-01", to: "2026-10-31" });
  assert.deepEqual(opens("זיכויים שיצאו על סוכן 31 מתחילת השנה"), { v: "agentSales", name: "31", group: "credits", ...year });
  // the doing word and the period words of the round
  assert.deepEqual(opens('הזמנות שנסגרו ע"י נועה שגיא ברבעון האחרון'), { v: "agentSales", agent: "31", group: "orders", from: "2026-08-01", to: "2026-10-31" });
  assert.deepEqual(opens("בא לי לראות כמה נועה שגיא מכרה מאז ינואר"), { v: "agentSales", agent: "31", group: "invoices", ...year });
  assert.deepEqual(opens("וואלה כמה מכר תומר בכר ברבעון הראשון"), { v: "agentSales", agent: "32", group: "invoices", from: "2026-01-01", to: "2026-03-31" });
  assert.deepEqual(opens("כמה מכרה נועה שגיא מתחילת השנה עד היום"), { v: "agentSales", agent: "31", group: "invoices", ...year });
  assert.deepEqual(opens("תומר בכר 2025"), { v: "agentSales", agent: "32", group: "invoices", from: "2025-01-01", to: "2025-12-31" });
  // the round's other side stays out
  for (const text of ["הסוכן נועה שגיא התקשרה, תפתח לי את הכרטיס של תומר אריזות", "מי הסוכן שמכר הכי הרבה השנה", "אילו לקוחות יש לתומר בכר", "כמה עמלה מגיעה לסוכנים החודש", "מה מספר הטלפון של סוכן א", "תחליף את הסוכן של נועה טקסטיל לסוכן א", "שלח מייל לנועה שגיא שתתקשר אליי"]) {
    const r = agentReport(text, TODAY, agents, customers);
    assert.ok(!r || "message" in r, text);
  }
  // the periods for everyone, not only here
  assert.deepEqual(scanRequest("חשבוניות מתחילת השנה עד היום", TODAY).period, year);
  assert.deepEqual(scanRequest("חשבוניות מתחילת החודש שעבר", TODAY).period, { from: "2026-10-01", to: TODAY });
  assert.deepEqual(scanRequest("הזמנות ברבעון השלישי", TODAY).period, { from: "2026-07-01", to: "2026-09-30" });
});

test("Grok round 1, 7.11 (147 wordings for every report, written without the rules; before: 95 right, 9 wrong, 30 to AI): its misses, with other names", () => {
  const customers = buildGazetteer(["מטבח הזית", "צבע כחול הפקות", "מאפיית ורד", "אורן-טק", "קרטון הדרום", "פרי ההר"].map((name, i) => ({ key: String(50 + i), name, city: "" })));
  const target = (text: string) => quickTarget(text, TODAY, customers)?.search ?? null;
  const supply = (key: string) => ({ v: "supply", key });
  // ordered vs supplied of a customer: it had no free-text way at all, and opened the card
  assert.deepEqual(target("מה עוד לספק למטבח הזית"), supply("50"));
  assert.deepEqual(target("מה נשאר לספק למאפיית ורד"), supply("52"));
  assert.deepEqual(target("מה נשאר לפרי ההר"), supply("55"));
  assert.deepEqual(target("אספקה פתוחה של צבע כחול הפקות"), supply("51"));
  assert.deepEqual(target("יתרה לאספקה של קרטון הדרום"), supply("54"));
  // the card stays the card for open orders (1.11), and the debt stays the debt
  assert.deepEqual(target("הזמנות פתוחות של אורן-טק"), { v: "customer", key: "53", tab: "orders" });
  assert.deepEqual(target("כמה נשאר לשלם למאפיית ורד"), { v: "customer", key: "52", tab: "debt" }, "money: the debt, not supply");
  // an item's balance, said in other words
  assert.deepEqual(target("כמה נשאר מ GL-00321"), { v: "balance", item: "GL-00321" });
  assert.deepEqual(target("כמה נשאר מההזמנה האחרונה BOX2210"), { v: "balance", item: "BOX2210" });
  assert.deepEqual(target("יתרת SLV220"), { v: "balance", item: "SLV220" });
  assert.deepEqual(target("יתרה של SLV220 של מטבח הזית"), { v: "balance", item: "SLV220", key: "50" });
  assert.deepEqual(target("כמה נשאר Dot170001 של קרטון הדרום"), { v: "balance", item: "Dot170001", key: "54" });
  // an item's orders with a customer named: the item report, which lists the customers
  assert.deepEqual(target("הזמנות של GL-00321 של מטבח הזית"), { v: "item", item: "GL-00321" });
  assert.deepEqual(target("הזמנות SLV220 של מאפיית ורד"), { v: "item", item: "SLV220" });
  // numbers: a customer's PO with a dash, a job by its word
  assert.deepEqual(target("PO 7781-12"), { v: "search", q: "7781-12", all: "1" });
  assert.deepEqual(target("מספר הזמנת לקוח 7781-12"), { v: "search", q: "7781-12", all: "1" });
  assert.deepEqual(target("עבודה 246010"), { v: "search", q: "246010", all: "1" });
  assert.deepEqual(target("ג'וב 246010"), { v: "search", q: "246010", all: "1" });
  assert.deepEqual(target("הזמנה 22510 של מישהו"), { v: "search", q: "22510", all: "1" });
  // words that only fill
  assert.deepEqual(target("חשבוניות של קרטון הדרום בלי תאריך"), { v: "customer", key: "54", tab: "invoices" });
  assert.deepEqual(target("חובות כלליים"), { v: "debts" });
  assert.deepEqual(target("רשימת לקוחות מלאה"), { v: "customers" });
  assert.deepEqual(target("כל הרשימה של לקוחות"), { v: "customers" });
  assert.deepEqual(target("לקוחות המפעל"), { v: "customers" });
  // round 2: abbreviations typed fast (before: 121 of 137 right, 10 to AI)
  assert.deepEqual(target("חש' השנה של מטבח הזית"), { v: "reports", group: "invoices", from: "2026-01-01", to: TODAY, key: "50" });
  assert.deepEqual(target("הז' השבוע"), { v: "reports", group: "orders", from: "2026-11-15", to: TODAY });
  assert.deepEqual(target("הצ' מחיר של פרי ההר מאז ינואר"), { v: "reports", group: "quotes", from: "2026-01-01", to: TODAY, key: "55" });
  assert.deepEqual(target("הז' של SLV220"), { v: "item", item: "SLV220" });
  assert.deepEqual(target("חובות לק'"), { v: "debts" });
  assert.deepEqual(target("רשימה של לק'"), { v: "customers" });
  assert.deepEqual(target("הזמנות של BOX2210 בלי לק'"), { v: "item", item: "BOX2210" });
  // "documents of" an agent
  const agents = agentGazetteer([{ no: 41, name: "יעל דגן" }]);
  assert.deepEqual((agentReport("מסמכים של יעל דגן השבוע", TODAY, agents, customers) as { search: unknown }).search, { v: "agentSales", agent: "41", group: "invoices", from: "2026-11-15", to: TODAY });
});

test("sales by agent: an AI answer is a proposal too. It needs the word or a name said, nothing else asked, and it is never learned", () => {
  const customers = buildGazetteer([{ key: "1", name: "הרי הגליל", city: "" }]);
  const vet = (o: Partial<HashIntent>, text: string) => vetAnswer(ai({ report: "agent", ...o }), text, TODAY, customers);
  assert.deepEqual(pick(vet({ customer: "דני", from: "2026-06-01", to: "2026-08-31" }, "אני צריך את מה שמכר דני הסוכן עד ספטמבר")), { report: "agent", group: "invoices", from: "2026-06-01", to: "2026-08-31", customer: "דני" });
  assert.deepEqual(pick(vet({ customer: "דני", from: "2020-01-01", to: "2026-01-01" }, "מה הוציא דני הסוכן")), { report: "agent", group: "invoices", customer: "דני" }, "no period in the words: none");
  assert.deepEqual(pick(vet({ customer: null, group: "orders" }, "הזמנות דרך הסוכן אצלנו")), { report: "agent", group: "orders" });
  const says = (o: Partial<HashIntent>, text: string) => vet(o, text).explanation;
  assert.equal(says({ customer: "מיכל" }, "מכירות של הסוכן דני"), NO_REPORT.none, "a name nobody said");
  assert.equal(says({ customer: null }, "כמה מכרנו סך הכל בספטמבר"), NO_REPORT.none, "no agent and no name");
  assert.equal(says({ customer: "הרי הגליל" }, "כמה מכרנו להרי הגליל"), NO_REPORT.none, "a customer on the list");
  assert.equal(says({ customer: null }, "איזה סוכן מכר הכי הרבה"), NO_REPORT.rank);
  assert.equal(says({ customer: "דני" }, "כמה הסוכן דני חייב"), NO_REPORT.none);
  assert.equal(says({ customer: "דני" }, "הזמנה 22392 של הסוכן דני"), NO_REPORT.none);
  assert.equal(vet({ customer: "דני", from: "2027-01-01", to: "2027-01-31" }, "חשבוניות של הסוכן דני בינואר הבא").report, "unclear");
  assert.equal(learnTemplate("מה הוציא דני הסוכן", ai({ report: "agent", customer: "דני", group: "invoices" }), TODAY, customers), null);
});

test("sales by agent: a name said finds the agent by whole words or his number; several are a choice", () => {
  const agents = [
    { no: 4, name: "חיים לוי", active: false },
    { no: 5, name: "חיים לוי", active: false },
    { no: 8, name: "דנה ברק", active: false },
    { no: 9, name: "דניאל גל", active: false },
  ];
  assert.deepEqual(matchAgents("דנה", agents).map((a) => a.no), [8]);
  assert.deepEqual(matchAgents("דנה ברק", agents).map((a) => a.no), [8]);
  assert.deepEqual(matchAgents("8", agents).map((a) => a.no), [8]);
  assert.deepEqual(matchAgents("חיים", agents).map((a) => a.no), [4, 5]);
  assert.deepEqual(matchAgents("דן", agents), [], "not a piece of a word");
  assert.deepEqual(matchAgents("אורי", agents), []);
  assert.deepEqual(matchAgents("77", agents), []);
});

test("balance to supply: the words decide over the AI, the item has to be said, and without an item the answer is a message", () => {
  // the AI opened the item's orders: the words ask for the balance
  assert.deepEqual(pick(vetAnswer(ai({ report: "item", item: "BOX1640" }), "יתרה לאספקה BOX1640", TODAY, list)), { report: "balance", item: "BOX1640" });
  // its own wording, with a word the rules don't know
  assert.deepEqual(pick(vetAnswer(ai({ report: "balance", item: "BOX1640" }), "כמה נותר עוד לסיפוק מ BOX1640", TODAY, list)), { report: "balance", item: "BOX1640" });
  // an item it made up: only what was said
  assert.deepEqual(pick(vetAnswer(ai({ report: "balance", item: "BOX9999" }), "כמה נשאר לספק מ BOX1640", TODAY, list)), { report: "balance", item: "BOX1640" });
  const none = vetAnswer(ai({ report: "balance", item: "BOX9999" }), "כמה נשאר לספק", TODAY, list);
  assert.deepEqual([none.report, none.explanation], ["unclear", NO_REPORT.balance]);
  // a customer's name in the request stays; a made-up customer doesn't pass
  assert.deepEqual(pick(vetAnswer(ai({ report: "balance", item: "BOX1640", customer: "נייר דרום" }), "יתרה לאספקה BOX1640 של נייר דרום", TODAY, list)), { report: "balance", item: "BOX1640", customer: "נייר דרום" });
  assert.equal(vetAnswer(ai({ report: "balance", item: "BOX1640", customer: "ממציא בעמ" }), "יתרה לאספקה BOX1640", TODAY, list).report, "unclear");
});

test("speech: a number said in words is the number, wherever a number is expected", () => {
  for (const [words, digits] of [
    ["ארבעים וחמש אלף מאה ושתיים", "45102"],
    ["חמש שלוש אחד אחד שתיים", "53112"],
    ["שבעים ושבעה אלף ארבעים ואחד", "77041"],
    ["שישים ושתיים אלף ארבע מאות ועשר", "62410"],
    ["שמונים ואחת אלף מאתיים", "81200"],
    ["שלושת אלפים מאתיים", "3200"],
    ["אפס אפס אפס אחד שתיים", "00012"],
    ["עשרים ושתיים שלושים", "2230"],
    ["ארבעים וחמש מאה ושתיים", "45102"],
    ["שתים עשרה", "12"],
    ["אחד עשר אלף", "11000"],
    ["אלפיים", "2000"],
    ["מאה שמונים", "180"],
  ] as const) {
    assert.equal(readNumber(words.split(" ").map((w) => (w.startsWith("ו") && w !== "ועשר" ? w.slice(1) : w.replace(/^ו/, "")))), digits, words);
  }
  for (const [text, query] of [
    ["תעודת משלוח חמש שלוש אחד אחד שתיים", "53112"],
    ["חשבונית ארבעים וחמש אלף מאה ושתיים", "45102"],
    ["חשבונית מספר שישים ושתיים אלף ארבע מאות ועשר", "62410"],
    ["פק ע שבעים ושבעה אלף ארבעים ואחד", "77041"],
    ["פקע שתיים ארבע חמש שלוש חמש שלוש", "245353"],
    ["הזמנה 26 סלש 00431", "26/00431"],
    ["הזמנה פנימית עשרים ושש לוכסן אפס אפס אפס שתיים שבע", "26/00027"],
  ] as const) {
    assert.deepEqual(quickTarget(text, TODAY)?.search, { v: "search", q: query, all: "1" }, text);
  }
  // בלי מקום שמצפה למספר: נשאר מילים
  assert.equal(spokenNumbers("שתי הזמנות אחרונות"), "שתי הזמנות אחרונות");
  assert.equal(spokenNumbers("הלקוח שבע ברכות"), "הלקוח שבע ברכות");
  assert.equal(spokenNumbers("חשבונית שלושים יום"), "חשבונית שלושים יום");
});

test("speech: a code said in letters is the code", () => {
  for (const [text, code] of [
    ["דאבל יו 1043", "W1043"],
    ["דאבליו 2210", "W2210"],
    ["איקס 1968", "X1968"],
    ["אם וואי 180127", "MY180127"],
    ["אס אל וי 245", "SLV245"],
    ["די או טי 164433", "DOT164433"],
    ["ג'י אל מקף 00012", "GL-00012"],
    ["בוקס 1640", "BOX1640"],
  ] as const) assert.equal(spokenCodes(text), code, text);
  assert.equal(spokenCodes("אל 1043"), "אל 1043", "one letter only for W and X");
  assert.deepEqual(quickTarget("מבלט דאבל יו 1043", TODAY)?.search, { v: "search", q: "W1043", all: "1" });
  assert.deepEqual(quickTarget("מי הזמין אם וואי 180127", TODAY)?.search, { v: "item", item: "MY180127" });
  assert.deepEqual(quickTarget("תפתח לי בבקשה את ההזמנות של פריט אס אל וי מאה שמונים", TODAY)?.search, { v: "item", item: "SLV180" });
});

test("periods: what the AI got wrong in the live round is computed here", () => {
  const dates = (text: string) => {
    const p = scanRequest(text, TODAY).period;
    return p ? [p.from, p.to] : null;
  };
  assert.deepEqual(dates("כל ההזמנות בין 3 ל-10 בנובמבר"), ["2026-11-03", "2026-11-10"]);
  assert.deepEqual(dates("הזמנות בין 3 ל 10 בנובמבר"), ["2026-11-03", "2026-11-10"]);
  assert.deepEqual(dates("תעודות משלוח מאחד באוקטובר עד חמישה עשר באוקטובר"), ["2026-10-01", "2026-10-15"]);
  assert.deepEqual(dates("הזמנות מ 1 באוגוסט עד 31 באוגוסט"), ["2026-08-01", "2026-08-31"]);
  assert.deepEqual(dates("הזמנות מ 20 בספטמבר עד 5 באוקטובר"), ["2026-09-20", "2026-10-05"]);
  assert.deepEqual(dates("הזמנות 5 בנובמבר"), ["2026-11-05", "2026-11-05"]);
  assert.deepEqual(dates("הזמנות מ5 בנובמבר"), ["2026-11-05", TODAY], "מ = since");
  assert.deepEqual(dates("תעודות משלוח מלפני שבוע ועד היום"), ["2026-11-11", TODAY]);
  assert.deepEqual(dates("תעודות משלוח מלפני שבועיים"), ["2026-11-04", TODAY]);
  assert.deepEqual(dates("הזמנות בשבועיים האחרונים"), ["2026-11-04", TODAY]);
  assert.deepEqual(dates("הזמנות ביומיים האחרונים"), ["2026-11-16", TODAY]);
  assert.deepEqual(dates("חשבוניות שלשום"), ["2026-11-16", "2026-11-16"]);
  assert.deepEqual(dates("הזמנות לחודש 02/26"), ["2026-02-01", "2026-02-28"]);
  assert.deepEqual(dates("ת מ של חודש שבע"), ["2026-07-01", "2026-07-31"]);
  assert.deepEqual(dates("חשבוניות מ-1.9.26"), ["2026-09-01", TODAY], "מ- is since, not that one day");
  assert.deepEqual(dates("הצעות מחיר מה-1.11"), ["2026-11-01", TODAY]);
  assert.deepEqual(dates("הצעות מחיר מה-1.12"), ["2025-12-01", TODAY], "the last time that date came");
  // חודש 13 הוא לא תאריך
  assert.equal(scanRequest("הזמנות לחודש 13/26", TODAY).period, null);
});

test("words from the live round are known now, so no AI is needed", () => {
  const search = (q: string) => ({ v: "search", q, all: "1" });
  assert.deepEqual(quickTarget("מה יש בחשבו נית 40655", TODAY)?.search, search("40655"));
  assert.deepEqual(quickTarget("אני צריכה לאתר את המבלט 5521", TODAY)?.search, search("5521"));
  assert.deepEqual(quickTarget("ה-PO של הלקוח 88231 כבר בייצור?", TODAY)?.search, search("88231"));
  assert.deepEqual(quickTarget("הזמנה 26/00987... מה קורה איתה", TODAY)?.search, search("26/00987"));
  assert.deepEqual(quickTarget("שנייה, תראה לי מי הלקוחות שלי", TODAY)?.search, { v: "customers" });
  assert.deepEqual(quickTarget("אפשר לראות את רשימת הלקוחות המלאה", TODAY)?.search, { v: "customers" });
  assert.deepEqual(quickTarget("שנייה, מה יצא אתמול מהמפעל", TODAY)?.search, { v: "reports", group: "notes", from: "2026-11-17", to: "2026-11-17" });
  assert.deepEqual(quickTarget("זיכוי שהוצאנו השבוע", TODAY)?.search, { v: "reports", group: "credits", from: "2026-11-15", to: TODAY });
  assert.deepEqual(quickTarget("תעודותמשלוח מתחילת ספטמבר", TODAY)?.search, { v: "reports", group: "notes", from: "2026-09-01", to: TODAY });
  assert.deepEqual(quickTarget("גש ללקוח 30457", TODAY)?.search, { v: "customer", key: "30457", tab: "orders" });
  assert.deepEqual(quickTarget("כרטיס חשבון 20418 בבקשה", TODAY)?.search, { v: "customer", key: "20418", tab: "orders" });
  assert.deepEqual(quickTarget("לקוח מספר שלושת אלפים מאתיים", TODAY)?.search, { v: "customer", key: "3200", tab: "orders" });
  assert.deepEqual(quickTarget("תגיד מי מהלקוחות שלי באיחור עם התשלום", TODAY)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("מה החזירו קרמיקה יפו", TODAY, list)?.search, { v: "reports", group: "returns", from: "2026-01-01", to: TODAY, key: "71128" });
  assert.deepEqual(quickTarget("מה הוחזר... מקרמיקה יפו", TODAY, list)?.search, { v: "reports", group: "returns", from: "2026-01-01", to: TODAY, key: "71128" });
  assert.deepEqual(quickTarget("מה קרמיקה יפו קונים ובכמה", TODAY, list)?.search, { v: "customer", key: "71128", tab: "items" });
  assert.deepEqual(quickTarget("בוא נראה מה קרמיקה יפו הזמינו מאיתנו מאז יולי", TODAY, list)?.search, { v: "reports", group: "orders", from: "2026-07-01", to: TODAY, key: "71128" });
});

test("no report for it: a fixed answer with no AI — send, create, change, rank, agent, why, and words with nothing to hold on to", () => {
  const says = (text: string) => refuseRequest(text, TODAY, list, !parseRequest(text, TODAY, list));
  for (const text of [
    "אפשר לשלוח את חשבונית 38412 ללקוח במייל",
    "תשלח לניב הודעה שיתקשר אליי",
    "תשלח לדקל את הצעת המחיר",
    "תבטל את ההזמנה של אלפא 2000",
    "תשנה את המחיר של BOX1640 ל-3.20",
    "אני מבקשת למחוק את תעודת המשלוח 52107 כי היא נרשמה פעמיים",
    "תעדכן את הטלפון של הלקוח",
    "פתח לקוח חדש בשם נקסטפק",
    "תדפיס את התעודה האחרונה",
    "תדפיס מדבקות למשטח",
    "תוציא חשבונית לנייר דרום",
    "תפתח הזמנה לנייר דרום",
    "אני רוצה להזמין BOX1640",
  ]) assert.equal(says(text), NO_REPORT.write, text);
  for (const text of ["מי הלקוח הכי גדול שלנו", "וואלה איזה לקוח קונה הכי הרבה", "אני מבקשת את חמשת הלקוחות המובילים של השנה", "חשבוניות השנה לעומת שנה שעברה"]) assert.equal(says(text), NO_REPORT.rank, text);
  for (const text of ["מה הסוכן דני מכר החודש", "אני מבקשת את ההזמנות של הסוכן משה לוי"]) assert.equal(says(text), NO_REPORT.agent, text);
  assert.equal(says("למה נייר דרום לא קיבלו תשובה"), NO_REPORT.why);
  for (const text of [
    "מה מזג האוויר מחר בצפון",
    "מה הרווח הגולמי החודש",
    "יהיה גשם בסוף השבוע",
    "אחי מי עובד במשמרת לילה היום",
    "אה רגע שנייה",
    "כמה קרטונים ייצרנו אתמול",
    "מי המתחרים שלנו בשוק",
    "מה אחוז הפחת במפעל",
    "כמה ימי חופש נשארו לי השנה",
    "תביא לי את זה מההוא מאתמול",
    "מתי המשאית מגיעה לפרוק",
  ]) assert.equal(says(text), NO_REPORT.none, text);

  // אלה כן דוחות, או שה־AI צריך לקרוא אותם
  for (const text of [
    "מי הכי חייב לנו",
    "תראה לי את כל מי שחייב לי כסף ומי מאחר הכי הרבה",
    "מה ההזמנה הכי אחרונה של נייר דרום",
    "מה נשאר לשלוח לנייר דרום",
    "הזמנות של נוסע לשלוח בעמ",
    "בוקר טוב אני על הכביש לפגישה אצל נייר דרום כמה הם חייבים",
    "הזמנות של תעדכן אותי בעמ",
    "חשבוניות ומשלוחים של החודש",
  ]) assert.equal(says(text), null, text);
  // לקוח שלא ברשימה (באתר כ־430 מכ־740): לא "לא זיהיתי". ה־AI קורא, וחשבשבת מחפשת
  for (const text of [
    "מה עם גולדפק",
    "תראו לי את גולדפק",
    "מה יש לגולדפק",
    "אני חדשה פה ולא מבינה בדוחות, תראו לי את גולדפק",
    "אני חדשה פה ולא מבינה בדוחות, מה יש לגולדפק",
    "צ. צור שירותים",
    "גולדפק",
    "כמה גובים המתחרים שלנו על קרטון גלי",
  ]) assert.equal(says(text), null, text);
  // שם שנראה כמו מילת דירוג או שאלה
  assert.equal(says("קופי טופ - דפוס אישי"), null);
  assert.equal(says("הזמנות של המוביל הירוק"), null);
  assert.notEqual(says("מה יש למה - נפלא"), NO_REPORT.why);
  // שם מהרשימה שיש בו מילה כזאת הוא לא פקודה
  const named = buildGazetteer([{ key: "1", name: "הכי טוב", city: "" }, { key: "2", name: "הסוכן הנוסע", city: "" }]);
  assert.equal(refuseRequest("הזמנות של הכי טוב ומשלוחים", TODAY, named, true), null);
  assert.equal(refuseRequest("הזמנות של הסוכן הנוסע ומשלוחים", TODAY, named, true), null);
});

test("vet: a customer with a document and no date is never this month's report; a period in the words is the period, whatever the AI says", () => {
  const month = { from: "2026-11-01", to: TODAY };
  // "הזמנות של X" פתח את החודש הנוכחי בלבד
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "orders", customer: "סוכנת ה", ...month }), "אני על הכביש רוצה הזמנות של סוכנת ה", TODAY, list)), { report: "customer", customer: "סוכנת ה", tab: "orders" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "notes", customer: "סוכנת ה", ...month }), "אני על הכביש רוצה משלוחים של סוכנת ה", TODAY, list)), { report: "customer", customer: "סוכנת ה", tab: "notes" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "invoices", customer: "סוכנת ה", ...month }), "אני על הכביש רוצה חשבוניות של סוכנת ה", TODAY, list)), { report: "customer", customer: "סוכנת ה", tab: "invoices" });
  // "מה הוחזר X" פתח את היום בלבד
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "returns", customer: "סוכנת ה", from: TODAY, to: TODAY }), "אני על הכביש מה הוחזר מסוכנת ה", TODAY, list)), { report: "docs", group: "returns", customer: "סוכנת ה", from: "2026-01-01", to: TODAY });
  // ביום ראשון "השבוע" נתן 25.10–1.11
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "credits", from: "2026-11-08", to: TODAY }), "אני על הכביש צריך זיכויים של השבוע", TODAY, list)), { report: "docs", group: "credits", from: "2026-11-15", to: TODAY });
  // "מאז יולי" נפל
  assert.deepEqual(pick(vetAnswer(ai({ report: "customer", customer: "סוכנת ה", tab: "orders" }), "בוא נראה על הכביש מה סוכנת ה הזמינו מאז יולי", TODAY, list)), { report: "docs", group: "orders", customer: "סוכנת ה", from: "2026-07-01", to: TODAY });
  assert.deepEqual(pick(vetAnswer(ai({ report: "customer", customer: "סוכנת ה", tab: "items" }), "על הכביש מה סוכנת ה קונים השנה", TODAY, list)), { report: "docs", group: "orders", customer: "סוכנת ה", from: "2026-01-01", to: TODAY });
  // ה־AI המציא תקופה: בלי מילים אין תקופה
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "notes", from: "2026-10-01", to: "2026-10-31" }), "על הכביש כל התעודות", TODAY, list)), { report: "docs", group: "notes" });
  // מילה שמשנה את התקופה: התאריכים של ה־AI נשארים
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "orders", from: "2026-01-01", to: "2026-10-31" }), "על הכביש הזמנות עד אוקטובר", TODAY, list)), { report: "docs", group: "orders", from: "2026-01-01", to: "2026-10-31" });
  // שם שיש בו מילת זמן הוא לא תאריך
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "orders", customer: "טעם החודש", ...month }), "על הכביש הזמנות של טעם החודש", TODAY, list)), { report: "customer", customer: "טעם החודש", tab: "orders" });
  // אין דוח חוב לפי תקופה: הלקוח נפתח, וההסבר אומר את זה
  const debt = vetAnswer(ai({ report: "customer", customer: "סוכנת ה", tab: "debt" }), "על הכביש כמה סוכנת ה חייב מהחודש שעבר", TODAY, list);
  assert.equal(debt.tab, "debt");
  assert.match(debt.explanation, /בלי תקופה/);
  // הזמנות פתוחות בניסוח שה־AI קורא: שנה אחורה, רק הפתוחות
  const open = vetAnswer(ai({ report: "docs", group: "orders", ...month }), "על הכביש הזמנות פתוחות", TODAY, list);
  assert.deepEqual([open.from, open.to, open.openOnly], ["2025-11-18", TODAY, true]);
});

test("vet: what the AI filled in must have been said", () => {
  // מספר הוא לקוח רק אם הוא ברשימה, או שנאמר שהוא לקוח
  assert.deepEqual(pick(vetAnswer(ai({ report: "customer", customer: "40655", tab: "debt" }), "על הכביש מה עם המספר 40655", TODAY, list)), { report: "search", query: "40655" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "customer", customer: "71128", tab: "orders" }), "על הכביש מה עם 71128", TODAY, list)), { report: "customer", customer: "71128", tab: "orders" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "customer", customer: "30457", tab: "orders" }), "על הכביש גש ללקוח 30457", TODAY, list)), { report: "customer", customer: "30457", tab: "orders" });
  assert.equal(vetAnswer(ai({ report: "customer", customer: "99999", tab: "orders" }), "על הכביש הזמנות של מישהו", TODAY, list).explanation, NO_REPORT.number);
  // שם שלא נאמר
  assert.equal(vetAnswer(ai({ report: "customer", customer: "קוקה קולה", tab: "orders" }), "על הכביש הזמנות של קולה", TODAY, list).report, "unclear");
  // שם שנאמר עם אות שימוש, חתוך, או עם שגיאה אחת
  assert.equal(vetAnswer(ai({ report: "customer", customer: "קרמיקה יפו", tab: "notes" }), "על הכביש מה שלחנו לקרמיקה יפו", TODAY, list).customer, "קרמיקה יפו");
  assert.equal(vetAnswer(ai({ report: "customer", customer: 'דנ"א - השרון', tab: "orders" }), "על הכביש הזמנות של דנ א השרון", TODAY, list).customer, 'דנ"א - השרון');
  assert.equal(vetAnswer(ai({ report: "customer", customer: "מאפיית הכרמל", tab: "orders" }), "על הכביש הזמנות של מאפית הכרמל", TODAY, list).customer, "מאפיית הכרמל");
  // חיפוש: המספר עצמו, בלי מילים; מספר שה־AI חישב — לא
  assert.deepEqual(pick(vetAnswer(ai({ report: "search", query: "תעודת משלוח 53112" }), "על הכביש תעודת משלוח 53112", TODAY, list)), { report: "search", query: "53112" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "search", query: "מבלט W1043" }), "על הכביש מבלט W1043", TODAY, list)), { report: "search", query: "W1043" });
  assert.equal(vetAnswer(ai({ report: "search", query: "450102" }), "על הכביש חשבונית ארבעים", TODAY, list).explanation, NO_REPORT.number);
  // חיפוש במילים: רק מה שנאמר, ולא כל המשפט
  assert.equal(vetAnswer(ai({ report: "search", query: "משפט שלא נאמר" }), "על הכביש קרטון גלי", TODAY, list).report, "unclear");
  assert.equal(vetAnswer(ai({ report: "search", query: "הזמנות של כולם" }), "הזמנות של כולם על הכביש", TODAY, list).report, "unclear");
  assert.deepEqual(pick(vetAnswer(ai({ report: "search", query: "קרטון גלי" }), "על הכביש קרטון גלי", TODAY, list)), { report: "search", query: "קרטון גלי" });
  // פריט: רק קוד שנאמר. "תעודות של פריט X" — אין כזה דוח, מחפשים את הקוד
  assert.deepEqual(pick(vetAnswer(ai({ report: "item", item: "BOX1640" }), "על הכביש כל ההזמנות של BOX1640", TODAY, list)), { report: "item", item: "BOX1640" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "item", item: "BOX9999" }), "על הכביש כל ההזמנות של BOX1640", TODAY, list)), { report: "item", item: "BOX1640" }, "the code that was said");
  assert.deepEqual(pick(vetAnswer(ai({ report: "item", item: "BOX1640" }), "על הכביש תעודות משלוח של פריט BOX1640", TODAY, list)), { report: "search", query: "BOX1640" });
  assert.equal(vetAnswer(ai({ report: "item", item: "BOX1640" }), "על הכביש כל ההזמנות", TODAY, list).report, "unclear");
});

test("vet: a report opens only if a word asks for it", () => {
  const no = (i: Partial<HashIntent>, text: string) => assert.equal(vetAnswer(ai(i), text, TODAY, list).report, "unclear", text);
  no({ report: "debts" }, "על הכביש מי הלקוח הגדול שלנו");
  no({ report: "debts" }, "מי שילם החודש על הכביש");
  no({ report: "customers" }, "הלקוחות של ניב");
  no({ report: "customers" }, "לקוחות בתל אביב");
  no({ report: "customers" }, "על הכביש מה המצב");
  no({ report: "docs", group: "invoices", from: "2026-11-01", to: TODAY }, "על הכביש כמה מכרנו החודש");
  no({ report: "docs", group: "orders", from: "2026-11-01", to: TODAY }, "על הכביש מה עם המלאי החודש");
  no({ report: "customer", customer: "נייר דרום", tab: "debt" }, "על הכביש הזמנות של נייר דרום");
  no({ report: "customer", customer: "נייר דרום", tab: "items" }, "על הכביש מה עם נייר דרום");
  no({ report: "customer", customer: "נייר דרום", tab: "invoices" }, "על הכביש מה עם נייר דרום");
  assert.equal(vetAnswer(ai({ report: "debts" }), "את מי אני צריך לרדוף על כסף", TODAY, list).report, "debts");
  assert.equal(vetAnswer(ai({ report: "debts" }), "תראה לי את כל מי שחייב לי כסף ומי מאחר הכי הרבה", TODAY, list).report, "debts");
  assert.equal(vetAnswer(ai({ report: "customers" }), "היי מה נשמע קיבלתי עוד אזור תקפיץ לי את רשימת הלקוחות", TODAY, list).report, "customers");
  assert.equal(vetAnswer(ai({ report: "customer", customer: "נייר דרום", tab: "orders" }), "על הכביש מה עם נייר דרום", TODAY, list).tab, "orders", "the card needs no word");
  const own = ai({ report: "unclear", explanation: "אפשר לבקש דוחות" });
  assert.equal(vetAnswer(own, "מה קורה", TODAY, list), own, "the AI's own 'unclear' stays");
});

test("vet: a customer from the list was said, and the AI opened a report of everybody: the report of that customer", () => {
  const month = { from: "2026-11-01", to: TODAY };
  assert.deepEqual(pick(vetAnswer(ai({ report: "debts" }), "על הכביש כמה כסף מגיע לנו מקרמיקה יפו", TODAY, list)), { report: "customer", customer: "קרמיקה יפו", tab: "debt" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "debts" }), "קרמיקה יפו על הכביש חייבים לנו", TODAY, list)), { report: "customer", customer: "קרמיקה יפו", tab: "debt" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "orders", ...month }), "על הכביש הזמנות של קרמיקה יפו", TODAY, list)), { report: "customer", customer: "קרמיקה יפו", tab: "orders" });
  assert.equal(vetAnswer(ai({ report: "customers" }), "על הכביש הלקוחות של קרמיקה יפו", TODAY, list).report, "unclear");
  // מי בפיגור: חוב קודם, גם אם ה־AI פתח את הלקוחות
  assert.equal(vetAnswer(ai({ report: "customers" }), "מי הלקוחות בפיגור הכי גדול", TODAY, list).report, "debts");
  // מילה שלא הובנה מיד אחרי המסמך מצמצמת אותו
  assert.equal(vetAnswer(ai({ report: "docs", group: "orders", ...month }), "הזמנות מבוטלות", TODAY, list).report, "unclear");
  assert.equal(vetAnswer(ai({ report: "docs", group: "notes", ...month }), "תעודות לאילת", TODAY, list).report, "unclear");
  // משפט חדש, או נהג שחזר: לא מצמצם
  assert.equal(vetAnswer(ai({ report: "docs", group: "invoices", ...month }), "הבוס רוצה לדעת מה חויב אתמול ואני כבר בדרך", TODAY, list).report, "docs");
  assert.equal(vetAnswer(ai({ report: "docs", group: "notes", ...month }), "הנהג חזר מהסיבוב ורוצה לראות מה יצא היום", TODAY, list).group, "notes");
  assert.equal(vetAnswer(ai({ report: "docs", group: "returns", customer: "קרמיקה יפו", ...month }), "על הכביש מה חזר מקרמיקה יפו", TODAY, list).group, "returns");
});

test("names on the list that start with an initial or a dictionary word, after a clitic", () => {
  const names = buildGazetteer([
    { key: "1", name: "י. ברוש", city: "" },
    { key: "2", name: "א. רוני אריזות", city: "" },
    { key: "3", name: "מה - נפלא", city: "" },
    { key: "4", name: "אשר לבנון - הפקות", city: "" },
  ]);
  assert.deepEqual(quickTarget("תעודת משלוח אחרונה לי. ברוש", TODAY, names)?.search, { v: "customer", key: "1", tab: "notes" });
  assert.deepEqual(quickTarget("כל מה שי. ברוש הזמינו", TODAY, names)?.search, { v: "customer", key: "1", tab: "orders" });
  assert.deepEqual(quickTarget("חשבוניות לא. רוני אריזות מאז ספטמבר", TODAY, names)?.search, { v: "reports", group: "invoices", from: "2026-09-01", to: TODAY, key: "2" });
  assert.deepEqual(quickTarget("תעודות משלוח למה - נפלא", TODAY, names)?.search, { v: "customer", key: "3", tab: "notes" });
  assert.deepEqual(quickTarget("תעודות משלוח לאשר לבנון - הפקות", TODAY, names)?.search, { v: "customer", key: "4", tab: "notes" });
  // greeting + "של": not the end of a name that has those words (found by the fuzz with real names)
  const hyphen = buildGazetteer([{ key: "9", name: "היי-פק מיסודה של", city: "" }]);
  assert.deepEqual(quickTarget("היי של 6/10/26 תעודות משלוח דחוף", TODAY, hyphen)?.search, { v: "reports", group: "notes", from: "2026-10-06", to: "2026-10-06" });
  // מילה מהמילון לבד היא עדיין המילה
  assert.equal(refuseRequest("למה אין משלוח", TODAY, names, true), NO_REPORT.why);
  assert.equal(refuseRequest("לאשר את ההזמנה", TODAY, names, true), NO_REPORT.write);
});

test("live round 2: a term or 'all the customers' beats one word of a name; a dropped customer doesn't open everybody's report; a range isn't widened", () => {
  const names = buildGazetteer([{ key: "1", name: "איש ה־IT לשעבר גרופ פרסום", city: "" }, { key: "2", name: "נייר דרום", city: "" }, { key: "3", name: "כרמל", city: "" }]);
  const month = { from: "2026-11-01", to: TODAY };
  // "איש ה־IT לשעבר חובות" הוא מונח; "כל הלקוחות" הם לא לקוח אחד
  assert.deepEqual(quickTarget("איש ה־IT לשעבר חובות של כל הלקוחות", TODAY, names)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("איש ה־IT לשעבר חובות", TODAY, names)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("גיול חובות", TODAY, names)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("איש ה־IT לשעבר גרופ פרסום כמה חייבים", TODAY, names)?.search, { v: "customer", key: "1", tab: "debt" }, "the whole name stays the customer");
  assert.deepEqual(quickTarget("החוב של גיל", TODAY, names)?.search, { v: "customer", key: "1", tab: "debt" }, "with a sign it's the customer");
  // ה־AI שמט לקוח: מילה שלא הובנה אחרי "נכנס" או "יצא" — הודעה, לא דוח של כולם
  assert.equal(vetAnswer(ai({ report: "docs", group: "orders", from: "2026-11-08", to: "2026-11-14" }), "מה נכנס מפלסטיקו בשבוע שעבר מבחינת הזמנות", TODAY, names).report, "unclear");
  assert.equal(vetAnswer(ai({ report: "docs", group: "notes", ...month }), "מה יצא לפלסטיקו החודש", TODAY, names).report, "unclear");
  assert.equal(vetAnswer(ai({ report: "docs", group: "notes", ...month }), "מה יצא מהמפעל החודש", TODAY, names).report, "docs", "from the plant: not a name");
  // טווח בסדר ובמילים
  const dates = (text: string) => {
    const p = scanRequest(text, TODAY).period;
    return p ? [p.from, p.to] : null;
  };
  assert.deepEqual(dates("הזמנות מהראשון באוקטובר ועד העשרים"), ["2026-10-01", "2026-10-20"]);
  assert.deepEqual(dates("הזמנות מהראשון באוקטובר ועד העשרים באוקטובר"), ["2026-10-01", "2026-10-20"]);
  assert.deepEqual(dates("הזמנות מהשלישי באוקטובר עד העשירי באוקטובר"), ["2026-10-03", "2026-10-10"]);
  assert.deepEqual(dates("הזמנות מ 5 באוקטובר עד 20"), ["2026-10-05", "2026-10-20"]);
  assert.deepEqual(dates("הזמנות מהראשון באוקטובר ועד העשרים ואחד"), ["2026-10-01", "2026-10-21"]);
  // שם שנגמר במספר סודר ואחריו חודש: לקוח וחודש (נמצא בהרצה עם שמות אמיתיים)
  const seventh = buildGazetteer([{ key: "7", name: "הכוכב השביעי", city: "" }]);
  assert.deepEqual(quickTarget("אספקות של הכוכב השביעי בפברואר", TODAY, seventh)?.search, { v: "reports", group: "notes", from: "2026-02-01", to: "2026-02-28", key: "7" });
  // ללא, בלי: מצמצמים, ואין דוח כזה
  assert.equal(localIntent("תציג לי את המשלוחים ללא ב 6.10.26", TODAY, names), null);
  assert.equal(localIntent("הזמנות בלי חשבונית", TODAY, names), null);
  // טווח שלא חישבנו: התאריכים של ה־AI, לא כל החודש
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "orders", from: "2026-10-01", to: "2026-10-20" }), "על הכביש הזמנות באוקטובר ועד אמצע", TODAY, names)), { report: "docs", group: "orders", from: "2026-10-01", to: "2026-10-20" });
  assert.deepEqual(pick(vetAnswer(ai({ report: "docs", group: "orders", from: "2026-10-01", to: "2026-10-20" }), "על הכביש הזמנות אוקטובר ועד אמצע", TODAY, names)), { report: "docs", group: "orders", from: "2026-10-01", to: "2026-10-20" }, "a time word isn't a narrowing word");
  // ימים בשבוע. 18.11.2026 הוא יום רביעי
  assert.deepEqual(dates("חשבוניות מיום ראשון"), ["2026-11-15", TODAY]);
  assert.deepEqual(dates("חשבוניות ביום שני"), ["2026-11-16", "2026-11-16"]);
  assert.deepEqual(dates("חשבוניות מיום רביעי"), ["2026-11-11", TODAY], "the same weekday: the time before");
  assert.deepEqual(dates("חשבוניות ביום רביעי"), [TODAY, TODAY]);
});

test("live round 2: words split by speech, accounting words, and context before a clear request", () => {
  const names = buildGazetteer([{ key: "1", name: "נייר דרום", city: "" }]);
  assert.deepEqual(quickTarget("תעודות מש לוח של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "notes" });
  assert.deepEqual(quickTarget("חש בוניות של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "invoices" });
  assert.deepEqual(quickTarget("הז מנות של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "orders" });
  // שתי מילים מוכרות, או שם: לא מחברים
  assert.equal(scanRequest("דני אל", TODAY).words.trim(), "דני אל");
  assert.deepEqual(quickTarget("כרטסת של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "debt" });
  assert.deepEqual(quickTarget("גיול נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "debt" });
  assert.deepEqual(quickTarget("תנועות בחשבון של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "debt" });
  assert.deepEqual(quickTarget("חשבוניות מרכזות של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "invoices" });
  assert.deepEqual(quickTarget("תעודות חיוב של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "invoices" });
  // הרשימה בשמה, עם הקשר לפניה
  assert.deepEqual(quickTarget("דנה ביקשה שאבדוק לה את רשימת הלקוחות המלאה", TODAY, names)?.search, { v: "customers" });
  assert.equal(quickTarget("רשימת הלקוחות בצפון", TODAY, names), null, "a word after it narrows it");
  assert.notDeepEqual(quickTarget("רשימת הלקוחות שהזמינו", TODAY, names)?.search, { v: "customers" }, "another report word");
  // שם אחרי ל, בלי מילת דוח: ה־AI יקרא
  assert.equal(refuseRequest("אני חדשה פה ולא מבינה בכלל מה יש לנייר", TODAY, names, true), null);
  // לקוח בשמו המלא, וכל השאר מילות שאלה: הכרטיס, בלי AI
  assert.deepEqual(quickTarget("מה עם נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "orders" });
  assert.deepEqual(quickTarget("מה קורה עם נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "orders" });
  assert.equal(quickTarget("מה עם נייר", TODAY, names), null, "part of a name: the AI reads it");
  // הקוד בדיבור, גם כשיש לקוח שבשמו המילה הזאת
  const box = buildGazetteer([{ key: "1", name: "איקו בוקס", city: "" }]);
  assert.deepEqual(quickTarget("כל ההזמנות של בוקס 1640", TODAY, box)?.search, { v: "item", item: "BOX1640" });
  assert.deepEqual(quickTarget("ההזמנות של איקו בוקס", TODAY, box)?.search, { v: "customer", key: "1", tab: "orders" });
  assert.equal(vetAnswer(ai({ report: "item", item: "BOX1640" }), "על הכביש הזמנות בוקס 1640", TODAY, box).item, "BOX1640", "said in speech");
  // שלילה לא נלמדת
  assert.equal(learnTemplate("החזרות סחורה סוכנת ה לא השנה", ai({ report: "docs", group: "returns", customer: "סוכנת ה", from: "2026-01-01", to: TODAY }), TODAY), null);
  // שם שיכול להיות רק לקוח: ישר לחשבשבת
  assert.equal(parseRequest("ריקי ברוש תפתח לי כרטיס בבקשה", TODAY, names)?.marked, true);
  assert.equal(parseRequest("כמה חייב ריקי ברוש", TODAY, names)?.marked, true);
  assert.equal(parseRequest("הזמנות מבוטלות", TODAY, names)?.marked, undefined, "orders + a word: not known to be a customer");
});

test("live round 3: a correction mid-sentence, stock, an agent as context, and what must never be learned", () => {
  const names = buildGazetteer([{ key: "1", name: "נייר דרום", city: "" }, { key: "2", name: "קרמיקה יפו צפון", city: "" }]);
  // תיקון באמצע משפט: מה שאחריו גובר
  assert.deepEqual(quickTarget("חשבוניות של נייר דרום החודש, לא רגע, החודש שעבר", TODAY, names)?.search, { v: "reports", group: "invoices", from: "2026-10-01", to: "2026-10-31", key: "1" });
  assert.deepEqual(quickTarget("הזמנות החודש, לא סליחה, בשבוע שעבר", TODAY, names)?.search, { v: "reports", group: "orders", from: "2026-11-08", to: "2026-11-14" });
  assert.deepEqual(quickTarget("כל החובות, לא רגע, רשימת הלקוחות", TODAY, names)?.search, { v: "customers" });
  assert.deepEqual(quickTarget("חשבוניות של נייר דרום, בעצם לא, תעודות משלוח", TODAY, names)?.search, { v: "customer", key: "1", tab: "notes" });
  // גם בלי הכללים: התקופה שנבדקת מול ה־AI היא זו שאחרי התיקון
  assert.deepEqual([vetAnswer(ai({ report: "docs", group: "invoices", from: "2026-10-01", to: "2026-10-31" }), "על הכביש חשבוניות החודש, לא רגע, החודש שעבר", TODAY, names).from], ["2026-10-01"]);
  assert.equal(learnTemplate("חשבוניות החודש, לא רגע, החודש שעבר", ai({ report: "docs", group: "invoices", from: "2026-10-01", to: "2026-10-31" }), TODAY), null, "a one-off sentence");
  // תיקון של שם: לא מנחשים
  assert.equal(quickTarget("הזמנות של נייר דרום, לא רגע, של קרמיקה", TODAY, names), null);

  // מלאי: אין דוח כזה
  const says = (text: string) => refuseRequest(text, TODAY, names, !parseRequest(text, TODAY, names));
  assert.equal(says("יש מלאי BOX1640"), NO_REPORT.stock);
  assert.equal(says("כמה גליונות נייר יש במלאי"), NO_REPORT.stock);
  assert.equal(says("כמה יש במלאי מ SLV180"), NO_REPORT.stock);
  assert.equal(quickTarget("יש מלאי BOX1640", TODAY, names), null);
  assert.equal(learnTemplate("יש מלאי BOX1640", ai({ report: "item", item: "BOX1640" }), TODAY)?.report, "item", "the check is the refusal before it: this request never reaches here");

  // סוכן: מסנן — הודעה. הקשר — לא
  assert.equal(says("ההזמנות של הסוכן משה"), NO_REPORT.agent);
  assert.equal(says("מה הסוכן דני מכר החודש"), NO_REPORT.agent);
  assert.equal(says("הלקוחות לפי סוכן"), NO_REPORT.agent);
  assert.equal(says("הסוכן ביקש ממני את החשבוניות של החודש"), null);
  assert.equal(says("הסוכן שלנו שאל אם יצאו התעודות של אתמול"), NO_REPORT.agent, "not a verb right after it: not guessed");

  // על הקו, מהר, ועוד מילים שלא חלק מהשם
  assert.deepEqual(quickTarget("קרמיקה יפו על הקו כמה הם חייבים", TODAY, names)?.search, { v: "customer", key: "2", tab: "debt" });
  assert.deepEqual(quickTarget("מהר החוב של נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "debt" });
  assert.deepEqual(parseRequest("פלסטיקו על הקו כמה הם חייבים", TODAY, names)?.intent.customer, "פלסטיקו", "not on the list: the phrase isn't part of the name");
  // הרשימה ומילים חדשות
  assert.deepEqual(quickTarget("נייר ביקש לראות את רשימה של כולם", TODAY, buildGazetteer([]))?.search, { v: "customers" });
  assert.deepEqual(quickTarget("אינדקס הלקוחות", TODAY, names)?.search, { v: "customers" });
  assert.deepEqual(quickTarget("כל הקליינטים", TODAY, names)?.search, { v: "customers" });
  assert.deepEqual(quickTarget("כל החיבים", TODAY, names)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("כמה חייבנו את נייר דרום", TODAY, names)?.search, { v: "customer", key: "1", tab: "invoices" });
  // מספר במילים אחרי "של"
  assert.deepEqual(quickTarget("חשבונית של שלושים ושבעה אלף ארבע מאות עשרים ושש", TODAY, names)?.search, { v: "search", q: "37426", all: "1" });

  // שם שנאמר ברווח במקום מקף הוא אותו שם, ולא לקוח אחר שיש לו אותן מילים
  const hyphened = buildGazetteer([{ key: "1", name: "נו-גרופ", city: "" }, { key: "2", name: 'נעמן גרופ (נ.ו.) בע"מ', city: "" }]);
  assert.deepEqual(quickTarget("נו גרופ תעודות זיכוי", TODAY, hyphened)?.search, { v: "reports", group: "credits", from: "2026-01-01", to: TODAY, key: "1" });
  // בתבנית: אף פעם לא שם של לקוח
  const list = buildGazetteer([{ key: "9", name: "אע-פק מלונות", city: "" }]);
  assert.equal(learnTemplate("מאע-פק מלונות הזמנות", ai({ report: "customer", customer: "מלונות", tab: "orders" }), TODAY), null, "a word with a hyphen");
  assert.equal(learnTemplate("הזמנות אצל מלונות יפים", ai({ report: "customer", customer: "יפים", tab: "orders" }), TODAY, list), null, "a word from a customer's name");
});

test("one name in several accounts opens the active one, which comes first; two different names ask", () => {
  const twins = [{ key: "2", name: 'דלתון גליל בע"מ', city: "" }, { key: "1", name: "דלתון גליל", city: "" }];
  assert.deepEqual(pickListed(twins), { key: "2" });
  const list = buildGazetteer(twins);
  assert.deepEqual(quickTarget("כמה חייב דלתון גליל", TODAY, list)?.search, { v: "customer", key: "2", tab: "debt" });
  const two = [{ key: "1", name: "דלתון גליל", city: "" }, { key: "3", name: "דלתון גליל דרום", city: "" }];
  assert.deepEqual(pickListed(two), { choices: two });
});

test("learning: an answer that opens this month for a customer isn't learned; a period in the words still is", () => {
  const month = { from: "2026-11-01", to: TODAY };
  assert.equal(learnTemplate("הזמנות של סוכנת ה", ai({ report: "docs", group: "orders", customer: "סוכנת ה", ...month }), TODAY), null);
  assert.equal(learnTemplate("הזמנות של סוכנת ה החודש", ai({ report: "docs", group: "orders", customer: "סוכנת ה", ...month }), TODAY)?.template, "הזמנות {customer} {period}");
  assert.equal(learnTemplate("תעודות משלוח", ai({ report: "docs", group: "notes", ...month }), TODAY)?.report, "docs", "with no customer this month is the default");
});

test("names: an acronym cut in speech is searched with its quote; a name with the agent word inside isn't read as a customer", () => {
  assert.deepEqual(customerVariants("דנ א - השרון"), ["דנ א - השרון", 'דנ"א - השרון']);
  assert.deepEqual(customerVariants("אריזות הגליל"), ["אריזות הגליל"]);
  assert.equal(localIntent("ההזמנות של הסוכן משה לוי", TODAY), null);
});

test("an AI that gets everything wrong: no report opens that the words didn't ask for", () => {
  const field = JSON.parse(readFileSync("_test/db/hash-field-requests.json", "utf8")) as { text: string; expect: Partial<HashIntent> & { report: string } }[];
  const OFF_TOPIC = ["מה מזג האוויר מחר בצפון", "הלקוחות של ניב", "מי הלקוח הכי גדול שלנו", "כמה מכרנו החודש", "כמה קרטונים ייצרנו אתמול", "מי עובד במשמרת לילה היום", "לקוחות בתל אביב", "מי שילם החודש", "ספר לי בדיחה"];
  const OTHER = "לקוח שלא נאמר";
  const month = { from: "2026-11-01", to: TODAY };
  const wrong: Partial<HashIntent>[] = [
    { report: "debts" },
    { report: "customers" },
    ...DOC_GROUP_IDS.map((group) => ({ report: "docs" as const, group, ...month })),
    ...DOC_GROUP_IDS.map((group) => ({ report: "docs" as const, group, customer: "אריזות הגליל", ...month })),
    ...DOC_GROUP_IDS.map((group) => ({ report: "docs" as const, group, customer: "אריזות הגליל", from: "2024-03-01", to: "2024-03-31" })),
    ...(["orders", "notes", "invoices", "items", "debt"] as const).map((tab) => ({ report: "customer" as const, customer: "אריזות הגליל", tab })),
    { report: "customer", customer: OTHER, tab: "orders" },
    { report: "customer", customer: "40655", tab: "debt" },
    { report: "item", item: "ZZZ999" },
    { report: "search", query: "99999" },
    { report: "search", query: "משפט שלם שאיש לא אמר" },
  ];
  const WORDS: Record<string, RegExp> = {
    debts: /חוב|חייב|חיב|יתר|פיגור|איחור|מאחר|גבי|כסף|תשלום|לשלם|שילם|שילמו|שולם|שולמו|משלם|חשבוניות פתוחות/,
    orders: /הזמ|מזמין|פתוח|פתוח|קונ|קנ|רוכש|לוקח|מוצר|פריט|מחיר|עולה|מכרנו|הוזמ/,
    notes: /תעוד|משלוח|משלח|אספק|ת\.?"?מ|סופק|סיפקנו|שלחנו|נשלח|יצא|קיבל|העמסנו|העפנו/,
    invoices: /חשבונ|חויב/,
    credits: /זיכ/,
    returns: /החזר|החזיר|חזר|הוחזר/,
    quotes: /הצע|הצענו|הצ"מ/,
    customers: /לקוחות/,
  };
  let opened = 0;
  let checked = 0;
  const expected = new Map(field.map((f) => [f.text, f.expect]));
  for (const text of [...field.map((f) => f.text), ...OFF_TOPIC]) {
    const scan = scanRequest(text.replace("אריזות הגליל", "{customer}"), TODAY);
    const want = expected.get(text);
    for (const bad of wrong) {
      const said = (w: string) => text.includes(w);
      const got = vetAnswer(ai(bad), text, TODAY, list);
      checked++;
      assert.ok(got.customer !== OTHER, `"${text}": a customer nobody said`);
      if (got.report === "unclear") continue;
      opened++;
      const label = `"${text}" ← ${JSON.stringify(bad)} → ${JSON.stringify(pick(got))}`;
      if (got.customer && /^\d+$/.test(got.customer)) assert.ok(said(got.customer), label);
      if (got.customer) assert.ok(said("אריזות הגליל") || said(got.customer), label);
      if (got.report === "debts") assert.match(text, WORDS.debts!, label);
      if (got.report === "customers") assert.match(text, WORDS.customers!, label);
      if (got.report === "customer" && got.tab === "debt") assert.match(text, WORDS.debts!, label);
      if (got.report === "customer" && got.tab === "notes") assert.match(text, WORDS.notes!, label);
      if (got.report === "customer" && got.tab === "invoices") assert.match(text, WORDS.invoices!, label);
      if (got.report === "docs") {
        assert.match(text, WORDS[got.group!]!, label);
        // לעולם לא "החודש" של ה־AI ללקוח, בלי תקופה במילים
        if (got.customer && !scan.period && !/20\d\d/.test(text)) assert.ok(got.from === "2026-01-01" && got.to === TODAY && ["returns", "credits", "quotes"].includes(got.group!), label);
        if (scan.period && !/עד|לפני|מאז|החל/.test(text)) assert.deepEqual([got.from, got.to], [scan.period.from, scan.period.to], label);
      }
      if (got.report === "item") assert.ok(said(got.item!) || scan.code === got.item, label);
      if (got.report === "search") assert.ok(said(got.query!) || scan.code === got.query || scan.num === got.query, label);
      // התשובה שעברה עם הלקוח הנכון היא הדוח הנכון, או חיפוש: מה שהמילים ביקשו, לא מה שה־AI אמר
      if (want && got.customer === "אריזות הגליל" && want.customer === "אריזות הגליל") {
        assert.equal(got.report, want.report, label);
        if (want.tab) assert.equal(got.tab, want.tab, label);
        if (want.group) assert.equal(got.group, want.group, label);
      }
    }
  }
  assert.ok(checked > 8000 && opened > 100, `checked ${checked}, opened ${opened}`);
});
