// הגדרות מקובצות (הבעלים 14.12.2026, "חלופה A" שלב 1 — rules/manage-nav.ts): כל לשונית של /manage בקבוצה אחת בדיוק, מה שכל אדם רואה
// הוא בדיוק canTab (בלי שינוי בהרשאות), קבוצה ריקה לא מוצגת, בלי ?tab= נפתחת הגדרה ולא טבלת ההזמנות, החיפוש מוצא לפי תווית /
// תיאור / מילות מפתח, פס "הקמת המפעל N / M" מרשימת הבעלים, ובטלפון נפתחים הרשימה וארוחות. כללים בלבד — בלי מסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  BOT_KEYS,
  botKeysFor,
  defaultManageTab,
  INBOX_SECTIONS,
  inboxSectionShown,
  inboxSectionsFor,
  manageLinkOf,
  descKey,
  hashPanelsFor,
  entryText,
  filterManage,
  groupKey,
  keywordsKey,
  labelKey,
  MANAGE_GROUPS,
  MANAGE_TAB_IDS,
  manageGroupsFor,
  manageOpensOnPhone,
  manageRedirect,
  manageTabOfLink,
  REDIRECT_TABS,
  searchNorm,
  setupProgress,
} from "@/lib/mes/rules/manage-nav";
import { canOpen, canTab, type ManagerRole } from "@/lib/mes/rules/roles";
import { checklist } from "@/lib/mes/rules/onboarding";
import { phoneScreen } from "@/lib/mes/rules/phone";
import { shortcutAllowed, SHORTCUTS } from "@/lib/mes/rules/home-shortcuts";
import { activeOf, NAV, navFor } from "@/lib/mes/rules/admin-nav";
import { makeT } from "@/lib/i18n/t";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";

const ALL_MODULES = ["meals", "attendance", "notify", "legacy", "quotes"];
const manager = (roles: ManagerRole[], modules: string[] = ALL_MODULES) => ({ role: "manager" as const, roles, modules });
const shape = (roles: ManagerRole[], modules?: string[]) => manageGroupsFor(manager(roles, modules)).map((g) => `${g.id}:${g.items.map((i) => i.id).join(",")}`);
const ROLES: ManagerRole[][] = [["owner"], ["admin"], ["production"], ["prepress"], ["sales"], ["print"], ["admin", "sales"], ["production", "prepress"]];

test("the 7 groups (the temporary daily-work group is gone after phases 4–5): every /manage tab is in exactly one group, the redirects in none; the route takes exactly these ids and draws every one", () => {
  assert.deepEqual(MANAGE_GROUPS.map((g) => g.id), ["people", "plant", "devices", "sales", "connect", "modules", "system"]);
  assert.deepEqual(MANAGE_GROUPS.filter((g) => g.collapsed).map((g) => g.id), ["system"], "only system and maintenance starts collapsed");
  const placed = MANAGE_GROUPS.flatMap((g) => g.items.filter((i) => i.tab).map((i) => i.tab!));
  assert.equal(new Set(placed).size, placed.length, "no tab twice");
  assert.deepEqual([...placed].sort(), MANAGE_TAB_IDS.filter((id) => !REDIRECT_TABS.includes(id)).sort(), "every tab once");
  assert.deepEqual([...REDIRECT_TABS], ["dayplan", "week", "orders", "wos", "trucks", "subscription", "partners", "agents"]);
  // כל פריט — לשונית או קישור; רק חשבשבת שניהם: ההגדרות למי שרואה את הלשונית, ולמי שלא (מכירות, סוכן) — הקישור לדוחות
  for (const entry of MANAGE_GROUPS.flatMap((g) => g.items)) assert.ok(Boolean(entry.tab) !== Boolean(entry.to) || entry.id === "hash", `${entry.id}: a tab or a link`);
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "connect")!.items.find((i) => i.id === "hash"), { id: "hash", tab: "hash", to: "/hash" });
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  assert.match(page, /const TABS = MANAGE_TAB_IDS;/, "?tab= takes the same list: old links keep working");
  for (const id of placed) assert.ok(page.includes(`shownTab === "${id}"`), `${id} is drawn`);
});

test("permissions don't change: what each person sees is exactly canTab (and canOpen for the /hash link), with a module off too; a group with nothing of theirs is not shown", () => {
  for (const modules of [ALL_MODULES, [], ["meals"]]) {
    for (const roles of ROLES) {
      const who = manager(roles, modules);
      const shown = manageGroupsFor(who);
      const tabs = shown.flatMap((g) => g.items.filter((i) => i.tab).map((i) => i.tab!));
      assert.deepEqual([...tabs].sort(), MANAGE_TAB_IDS.filter((id) => !REDIRECT_TABS.includes(id) && canTab(who, id)).sort(), `${roles} ${modules}`);
      assert.equal(shown.some((g) => g.items.some((i) => i.id === "hash")), canTab(who, "hash") || canOpen(who, "/hash"), `${roles} hash`);
      for (const entry of shown.flatMap((g) => g.items)) assert.ok(Boolean(entry.tab) !== Boolean(entry.to), `${roles} ${entry.id}: one of the two, per person`);
      assert.ok(shown.every((g) => g.items.length > 0), "no empty group");
    }
  }
  assert.deepEqual(shape(["owner"]), [
    "people:people",
    "plant:identity,workhours,numbering,stages",
    "devices:printers,prints,servers,tablets",
    "sales:price,import",
    "connect:inbox,notify,wasign,hash,bots",
    "modules:modules,meals,attendance",
    "system:backup,legacy,purge,ai",
  ]);
  assert.deepEqual(shape(["admin"]), ["people:people", "plant:identity,numbering", "devices:servers", "sales:import", "connect:inbox,notify,wasign,hash,bots", "modules:meals,attendance"]);
  // קדם דפוס: המפעל ← שלבים (בעלים 2.11), ושעות העבודה שהיו בתוך השלבים (שלב 6)
  assert.deepEqual(shape(["prepress"]), ["plant:workhours,stages"], "prepress: only the plant → stages and its work hours");
  assert.deepEqual(shape(["sales"]), ["sales:price", "connect:hash"]);
  // ייצור: החתימה בוואטסאפ — הייתה בתוך "משאית" שלו (שלב 5); טלפוני הסוכנים — בכרטיס העובד (הבעלים 14.12), וטלפון חסר של סוכן ייצור
  // ממלא במשלוחים ("חסר"). + בוטים ומפתחות (שלב 7): בוט הלוגיסטיקה, שהכרטיס שלו בהגדרות המשאיות שלו
  assert.deepEqual(shape(["production"]), ["devices:tablets", "connect:wasign,bots"]);
  assert.deepEqual(shape(["print"]), []);
  // מודול כבוי — הלשונית שלו נעלמת גם אצל הבעלים, וכך גם קבוצה שנשארה ריקה
  assert.deepEqual(shape(["admin"], []), ["people:people", "plant:identity,numbering", "devices:servers", "sales:import", "connect:inbox,wasign,hash,bots"]);
  assert.deepEqual(manageGroupsFor({ role: "operator", roles: [] }), [], "a worker sees nothing");
  assert.deepEqual(manageGroupsFor({ role: "manager", roles: ["owner"], partnerId: "p1" }), [], "a supplier user sees nothing");
});

test("/manage with no ?tab= opens the person's first setting, not the heavy orders table (review §2.1 item 2); system and outside links are never the default", () => {
  const cases: [ManagerRole[], string | undefined][] = [
    [["owner"], "people"],
    [["admin"], "people"],
    [["prepress"], "stages"],
    [["sales"], "price"],
    [["production"], "tablets"],
    [["admin", "sales"], "people"],
    [["print"], undefined],
  ];
  for (const [roles, want] of cases) assert.equal(defaultManageTab(manager(roles)), want, roles.join());
  for (const roles of ROLES) assert.notEqual(defaultManageTab(manager(roles)), "orders", roles.join());
});

test("search in settings (\"חיפוש בהגדרות\"): every word must be in the item's label, description or keywords; empty = everything as is; a group with no hit is hidden; English keywords work from the Hebrew screen", () => {
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  const ids = (q: string, groups = owner, t = T.t) => filterManage(groups, q, (e) => entryText(e, t)).flatMap((g) => g.items.map((i) => i.id));
  assert.equal(filterManage(owner, "  ", (e) => entryText(e, T.t)), owner, "empty: the same groups");
  assert.deepEqual(ids("מדפסת"), ["printers"]);
  assert.deepEqual(ids("שעות עבודה"), ["workhours"], "work hours are their own item (phase 6), found by search");
  assert.deepEqual(ids("חותמת"), ["identity"], "the plant stamp is with the plant on documents (phase 6)");
  assert.deepEqual(ids("gmail"), ["inbox"]);
  assert.deepEqual(ids("WhatsApp"), ["notify", "wasign", "bots"], "case does not matter (the meals WhatsApp bot is in bots and keys)");
  assert.deepEqual(ids("גיבוי"), ["backup"], "the collapsed group is searched too");
  assert.deepEqual(ids("מחירון"), ["price"]);
  assert.deepEqual(ids("שולחי מיילים"), ["inbox"], "sender sorting is part of the order inbox (phase 7)");
  assert.deepEqual(ids("מדפסת סוכן"), ["printers"], "two words, both in the item");
  assert.deepEqual(ids("חשבשבת"), ["hash"], "one place for Hashavshevet (phase 2)");
  assert.deepEqual(ids("התאמת כמויות"), ["hash"]);
  assert.deepEqual(ids("אלפון"), ["hash"]);
  assert.deepEqual(ids("zzzz"), []);
  assert.deepEqual(filterManage(owner, "סוכן טלפון", (e) => entryText(e, T.t)).map((g) => g.id), ["people"], "only the group with a hit");
  // מה שלא בתפקיד לא נמצא
  assert.deepEqual(ids("גיבוי", manageGroupsFor(manager(["admin"]))), []);
  assert.deepEqual(ids("printer", owner, makeT("en").t), ["printers"], "the English book");
  assert.equal(searchNorm("  ח״פ  ׳WhatsApp׳ "), "ח פ whatsapp");
});

test("the setup bar \"הקמת המפעל N / M\" from the owner's checklist: optional steps don't count, the next step is the first not done (the missing server first), nothing when there's no list or all is done", () => {
  const base = { server: true, company: true, numbering: true, firstJob: true, customers: true, printers: true, directPrint: false, stationScreens: true, finance: true };
  assert.equal(setupProgress(null), null, "not a /start plant's owner: no bar");
  assert.equal(setupProgress(checklist(base)), null, "all done (direct print is optional): no bar");
  const half = setupProgress(checklist({ ...base, company: false, printers: false, meals: false }));
  assert.deepEqual(half && { done: half.done, total: half.total, next: half.next?.id }, { done: 5, total: 8, next: "company" });
  assert.equal(manageTabOfLink(half!.next!.to), "identity", "a /manage step opens its tab in place");
  const noServer = setupProgress(checklist({ ...base, server: false, company: false }));
  assert.deepEqual(noServer && { done: noServer.done, total: noServer.total, next: noServer.next?.id }, { done: 6, total: 8, next: "server" });
  assert.equal(manageTabOfLink("/downloads"), null);
  assert.equal(manageTabOfLink("/manage?tab=nothing"), null);
  assert.equal(manageTabOfLink("/manage?tab=tablets"), "tablets");
});

test("on a phone: the grouped list itself and the meals tab open; every other tab keeps 'מותאם למחשב'", () => {
  assert.equal(phoneScreen("/manage"), false, "the path itself is still not a phone screen");
  for (const tab of [undefined, null, ""]) assert.equal(manageOpensOnPhone(tab), true, `list (${tab})`);
  assert.equal(manageOpensOnPhone("meals"), true);
  for (const tab of ["people", "printers", "agents", "wasign", "stages", "numbering", "modules"]) assert.equal(manageOpensOnPhone(tab), false, tab);
  assert.equal(manageOpensOnPhone("import"), true, "/setup/import is a phone screen, so its item is too (phase 6)");
  const app = readFileSync("src/routes/_app.tsx", "utf8");
  assert.match(app, /manageOpensOnPhone\(search\?\.tab\)/, "the gate in _app.tsx asks the rule");
});

test("one name everywhere (review §2.2): the page, the side menu and the home tiles say \"הגדרות\"; every group and item has Hebrew and English text, labels unique, the new names of the proposal", () => {
  assert.equal(he["mng.title"], "הגדרות");
  assert.equal(en.ui["mng.title"], "Settings");
  const settings = NAV.find((g) => g.id === "plant")!.items.find((i) => i.id === "settings")!;
  assert.deepEqual(settings.label, { he: "הגדרות", en: "Settings" });
  assert.match(readFileSync("src/routes/_app/index.tsx", "utf8"), /id: "manage", label: "הגדרות"/);
  assert.match(readFileSync("src/routes/_app/floor.tsx", "utf8"), /label: "הגדרות", hint: "[^"]+", to: "\/manage"/);
  const keys = [
    ...MANAGE_GROUPS.map((g) => groupKey(g.id)),
    ...MANAGE_GROUPS.flatMap((g) => g.items.flatMap((i) => [labelKey(i.id), descKey(i.id), keywordsKey(i.id)])),
  ];
  for (const key of keys) {
    assert.ok((he as Record<string, string>)[key]?.trim(), `he ${key}`);
    for (const [name, book] of [["en", en], ["th", th], ["hi", hi]] as const) {
      const text = (book.ui as Record<string, string>)[key];
      assert.ok(text?.trim(), `${name} ${key}`);
      assert.ok(!/[֐-׿]/.test(text), `${name} ${key}: no Hebrew`);
    }
  }
  const labels = MANAGE_GROUPS.flatMap((g) => g.items.map((i) => (he as Record<string, string>)[labelKey(i.id)]));
  assert.equal(new Set(labels).size, labels.length, "no label twice");
  const label = (id: string) => (he as Record<string, string>)[labelKey(id)];
  assert.equal(label("price"), "מחירון", "the same name as the menu");
  assert.equal(label("inbox"), "תיבת הזמנות");
  assert.equal(label("bots"), "בוטים ומפתחות");
  assert.equal(label("stages"), "שלבים ומכונות");
  assert.equal(label("tablets"), "טאבלטים לתחנות");
  assert.equal(label("ai"), "כלי AI");
});

// שלב 2 (הבעלים 14.12.2026): הגדרות חשבשבת יוצאות מ"מערכת ישנה" ו"ספקים ולקוחות" ללשונית hash בחיבורים. אותם תפקידים רואים את אותם
// פאנלים — רק המקום משתנה — וכלי ההתאמה לא נעלמים יותר כשמודול legacy כבוי (באג: manage.tsx ~154, registry.ts ~135)
test("Hashavshevet settings in one place (phase 2): the same roles see the same panels as before, the matching tools no longer vanish with the old-system module off, sales keep the link to the reports", () => {
  const MOVED_FROM_PARTNERS = ["customerIndex", "hashAgents"];
  const MOVED_FROM_LEGACY = ["shipRecon", "reconcile", "noteMerge"];
  for (const roles of ROLES) {
    for (const modules of [ALL_MODULES, ALL_MODULES.filter((m) => m !== "legacy"), []]) {
      const who = manager(roles, modules);
      const panels = hashPanelsFor(who);
      // לפני: אלפון וסוכנים בלשונית partners, כלי ההתאמה בלשונית legacy (בעלים, מודול legacy)
      const before = [...(canTab(who, "partners") ? MOVED_FROM_PARTNERS : []), ...(canTab(who, "legacy") ? MOVED_FROM_LEGACY : [])];
      // אחרי: כלי ההתאמה למי שראה את legacy כשהמודול דולק (בעלים) — בלי תלות במודול
      const ownerOfLegacy = canTab(manager(roles, ALL_MODULES), "legacy");
      const after = [...(canTab(who, "partners") ? MOVED_FROM_PARTNERS : []), ...(ownerOfLegacy ? MOVED_FROM_LEGACY : [])];
      assert.deepEqual(panels.filter((p) => p !== "connection"), after, `${roles} ${modules}`);
      if (modules.includes("legacy")) assert.deepEqual(panels.filter((p) => p !== "connection"), before, `${roles}: exactly as before while legacy is on`);
      // מצב החיבור — למי שרואה את אלפון הלקוחות (אדמיניסטרציה, בעלים)
      assert.equal(panels.includes("connection"), canTab(who, "partners"), `${roles} connection`);
      assert.equal(canTab(who, "hash"), canTab(who, "partners"), `${roles}: the tab = the roles that saw the moved panels`);
    }
  }
  // הבאג: מפעל בלי המערכת הישנה (כל מפעל לקוח חדש) — הבעלים רואה את כלי ההתאמה
  const owner = manager(["owner"], []);
  assert.equal(canTab(owner, "legacy"), false);
  assert.deepEqual(hashPanelsFor(owner), ["connection", "customerIndex", "hashAgents", "shipRecon", "reconcile", "noteMerge"]);
  assert.deepEqual(hashPanelsFor(manager(["admin"], [])), ["connection", "customerIndex", "hashAgents"], "admin: never the owner's matching tools");
  assert.deepEqual(hashPanelsFor(manager(["sales"])), []);
  // מכירות וסוכן: הפריט "חשבשבת" נשאר קישור לדוחות; בעלים ואדמיניסטרציה: לשונית ההגדרות
  const hashEntry = (who: Parameters<typeof manageGroupsFor>[0]) => manageGroupsFor(who).flatMap((g) => g.items).find((i) => i.id === "hash");
  assert.deepEqual(hashEntry(manager(["sales"])), { id: "hash", to: "/hash" });
  assert.deepEqual(hashEntry(manager(["admin"])), { id: "hash", tab: "hash" });
  assert.deepEqual(hashEntry(manager(["owner"], [])), { id: "hash", tab: "hash" });
  assert.equal(hashEntry(manager(["prepress"])), undefined);
  // המסך: legacy רק עם סנכרון המערכת הישנה, partners רק עם הסיווג; הפאנלים של חשבשבת בלשונית hash, לפי hashPanelsFor
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  const branch = (tab: string) => page.slice(page.indexOf(`shownTab === "${tab}" ? (`), page.indexOf(") : null}", page.indexOf(`shownTab === "${tab}" ? (`)));
  assert.doesNotMatch(branch("legacy"), /HashReconcilePanel|ShipHashReconPanel|HashNoteMergePanel/);
  assert.match(branch("legacy"), /<LegacySyncPanel \/>/);
  // סיווג השולחים (היה partners; מ־שלב 7 חלק של תיבת הזמנות) — בלי האלפון והסוכנים
  const inboxTab = page.slice(page.indexOf("function InboxTab("), page.indexOf("\n}\n", page.indexOf("function InboxTab(")));
  assert.doesNotMatch(inboxTab, /CustomerIndexPanel|HashAgentsPanel/);
  assert.match(page, /const panels = hashPanelsFor\(profile\)/);
  // קישור מהתפעול ("הסוכן של חשבשבת לא פנה") פותח את ההגדרה, גם במפעל בלי המערכת הישנה
  assert.match(readFileSync("src/modules/ops_center/server/ops-center.server.ts", "utf8"), /kind: "hashAgentOffline"[^\n]*href: "\/manage\?tab=hash"/);
});

// שלב 3 (הבעלים 14.12.2026): מקום אחד לבחור מדפסת לתחנה. PrintersStep (אשף /start) הוא העורך היחיד ב"מדפסות", עם מדפסת תעודות המשלוח;
// הטופס הישן "ברירת מחדל לכל תחנה" (על CENTERS הקבוע — שגוי ללקוח עם שלבים אחרים) ו"הוספת מדפסת" השני ירדו; היומן — "תור ההדפסות"
test("one place to choose a station's printer (phase 3): PrintersStep is the only editor in Printers, with the delivery-note printer and agent (win:) printers; the old CENTERS form and the second 'add printer' are gone; the print log is its own item for the same roles", () => {
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  const printersTab = page.slice(page.indexOf("function PrintersTab() {"), page.indexOf("\n}\n", page.indexOf("function PrintersTab() {")));
  assert.match(printersTab, /<PrintersStep key=\{rev\} notePrinter \/>/, "the setup-wizard component, open at the top, with the delivery-note printer");
  assert.doesNotMatch(page, /\bCENTERS\b/, "no fixed station catalogue on the screen");
  assert.doesNotMatch(page, /ברירת מחדל לכל תחנה|הוספת מדפסת|setStationPrinter|savePrinter/, "no second station form, no second add-printer");
  assert.doesNotMatch(page, /function (KeptPrints|LabelPrints|PrinterRow)\b/);
  assert.match(page, /shownTab === "prints" \? <PrintQueuePanel \/>/);
  // PrintersStep covers what the old form covered: agent printers by address with their paper, retired printers, the note printer
  const step = readFileSync("src/components/setup/printers-step.tsx", "utf8");
  assert.match(step, /listStageSetup\(\)/, "the stations are the plant's own stages");
  assert.match(step, /d\.kind === "" \? \{ paper: d\.paper \} : \{\}/, "an agent printer saves its paper (A4 / 62 mm labels)");
  assert.match(step, /restorePrinter\(/);
  assert.match(step, /setStation\(SHIP_STAGE, "note"/);
  // the stages screen: per-machine choice stays; the stage printer is the owner's link to Printers, prepress (who can't open Printers) keeps it
  const stages = readFileSync("src/components/manage-stages.tsx", "utf8");
  assert.match(stages, /setMachinePrinter/);
  assert.match(stages, /owner \? \([\s\S]*?search=\{\{ tab: "printers" \}\}/);
  // "תור ההדפסות": in Printing and devices, right after Printers, seen by exactly who sees Printers
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "devices")!.items.map((i) => i.id), ["printers", "prints", "servers", "tablets"]);
  for (const roles of ROLES) for (const modules of [ALL_MODULES, []]) assert.equal(canTab(manager(roles, modules), "prints"), canTab(manager(roles, modules), "printers"), `${roles}`);
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  const ids = (q: string) => filterManage(owner, q, (e) => entryText(e, T.t)).flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(ids("תור"), ["prints"]);
  assert.deepEqual(ids("תעודות משלוח"), ["printers"], "the delivery-note printer is found under Printers");
  // a print stuck in the queue (ops) opens the queue; an agent offline still opens Printers
  const ops = readFileSync("src/modules/ops_center/server/ops-center.server.ts", "utf8");
  assert.match(ops, /kind: "printStuck"[^\n]*href: "\/manage\?tab=prints"/);
  assert.match(ops, /kind: "agentOffline"[^\n]*href: "\/manage\?tab=printers"/);
});

// שלב 4 (הבעלים 14.12.2026): עבודה שוטפת יוצאת מההגדרות. הזמנות ← מסך משלו /orders ב«היום» ליד "פתיחת הזמנה" (אותו רכיב), פקעות ← /lookup
// (שמכסה אותן: סטטוס, לקוח, מק״ט, כמות וקישור לפקע, עם חיפוש), וניקוי ההזמנות הישנות (כפתור לבעלים בתוך "הזמנות") ← פריט משלו
// ב"מערכת ותחזוקה". אותם אנשים רואים את אותם דברים, במקום אחר; קישור ישן ‎?tab=orders‎ / ‎?tab=wos‎ נפתח במקום החדש
test("daily work leaves settings (phase 4): /orders opens for exactly who saw the orders tab, next to 'פתיחת הזמנה' in Today; wos → /lookup; the old-orders cleanup is the owner's own item; old ?tab= links redirect", () => {
  for (const modules of [ALL_MODULES, [], ["meals"]]) {
    for (const roles of ROLES) {
      const who = manager(roles, modules);
      assert.equal(canOpen(who, "/orders"), canTab(who, "orders"), `${roles} ${modules}: /orders = the orders tab`);
      const menu = navFor({ ...who, machines: [] }).flatMap((g) => g.items.map((i) => i.id));
      assert.equal(menu.includes("orders"), canTab(who, "orders"), `${roles}: the menu item`);
      // פקעות: מי שראה את הלשונית פותח את /lookup
      if (canTab(who, "wos")) assert.ok(canOpen(who, "/lookup"), `${roles}: wos → /lookup`);
      // ניקוי: היה כפתור לבעלים בלבד בתוך הלשונית "הזמנות"
      assert.equal(canTab(who, "purge"), canTab(who, "orders") && roles.includes("owner"), `${roles}: purge`);
    }
  }
  assert.equal(canOpen({ role: "operator", roles: [] }, "/orders"), false);
  assert.equal(canOpen({ role: "manager", roles: ["owner"], partnerId: "p1" }, "/orders"), false);
  const today = NAV.find((g) => g.id === "today")!.items;
  const at = today.findIndex((i) => i.id === "orders");
  assert.equal(today[at - 1]?.id, "order", "right after 'פתיחת הזמנה'");
  assert.deepEqual({ ...today[at], label: undefined }, { id: "orders", label: undefined, to: "/orders" });
  assert.deepEqual(activeOf("/orders"), { group: "today", item: "orders" });
  assert.deepEqual(activeOf("/order"), { group: "today", item: "order" });
  assert.equal(phoneScreen("/orders"), false, "the orders tab was not a phone tab");
  // הפניות
  assert.equal(manageRedirect("orders"), "/orders");
  assert.equal(manageRedirect("wos"), "/lookup");
  assert.equal(manageRedirect("dayplan", "2026-12-14"), "/dispatch?view=day&day=2026-12-14");
  assert.equal(manageRedirect("week"), "/dispatch?view=week");
  for (const id of MANAGE_TAB_IDS.filter((x) => !REDIRECT_TABS.includes(x))) assert.equal(manageRedirect(id), null, id);
  assert.ok(!MANAGE_GROUPS.flatMap((g) => g.items).some((i) => i.id === "orders" || i.id === "wos"), "not items any more");
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "system")!.items.map((i) => i.id), ["backup", "legacy", "purge", "ai"]);
  // המסכים: /orders = מעטפת לאותה טבלה; בהגדרות אין יותר טבלת הזמנות / פקעות; הניקוי — פריט
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  assert.doesNotMatch(page, /function (OrdersTab|WosTab|PurgeDialog)\b|listWorkOrders|listOrders/);
  assert.match(page, /manageRedirect\(picked/);
  assert.match(page, /shownTab === "purge" \? <PurgeOrdersPanel \/>/);
  assert.match(readFileSync("src/routes/_app/orders.tsx", "utf8"), /createFileRoute\("\/_app\/orders"\)[\s\S]*<OrdersTable \/>/);
  const table = readFileSync("src/components/orders-table.tsx", "utf8");
  assert.match(table, /listOrders\(/);
  assert.match(table, /DueDateDialog/);
  assert.doesNotMatch(table, /purgeOldOrders|PurgeDialog/);
  assert.match(table, /owner \? \([\s\S]*?search=\{\{ tab: "purge" \}\}/, "the owner's link to the cleanup");
  assert.match(readFileSync("src/lib/mes/api/order-archive.ts", "utf8"), /requireRole\(member, "owner"\)/, "the server keeps it the owner's");
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  assert.deepEqual(filterManage(owner, "ניקוי", (e) => entryText(e, T.t)).flatMap((g) => g.items.map((i) => i.id)), ["purge"]);
});

// שלב 5 (הבעלים 14.12.2026): "משאית" ← ‎/dispatch?view=settings‎ (אותם תפקידים כמו /dispatch), ושני הכרטיסים שאינם של המשאיות — טלפוני
// הסוכנים (אנשים) והחתימה בוואטסאפ (חיבורים, ליד התראות וואטסאפ) — פריטים לאותם תפקידים. מפתח בוט הלוגיסטיקה נשאר עם המשאיות.
// ארוחות: העבודה היומית (ההזמנות של היום, PDF, אחרי סגירה, דוח) ← /meals, גם בטלפון; התפריט וההגדרות נשארים בהגדרות.
test("phase 5: truck settings in /dispatch?view=settings, agent phones and WhatsApp signing are settings items, for the same people; the daily meals screen /meals for exactly who saw the meals tab (phone too), the menu stays in settings", () => {
  for (const modules of [ALL_MODULES, [], ["meals"], ["notify"]]) {
    for (const roles of ROLES) {
      const who = manager(roles, modules);
      const trucks = canTab(who, "trucks");
      assert.equal(canOpen(who, "/dispatch"), trucks, `${roles} ${modules}: /dispatch = the trucks tab`);
      assert.equal(canTab(who, "agents"), trucks, `${roles} ${modules}: agent phones`);
      assert.equal(canTab(who, "wasign"), trucks, `${roles} ${modules}: WhatsApp signing (core, not the notify module)`);
      assert.equal(canOpen(who, "/meals"), canTab(who, "meals"), `${roles} ${modules}: /meals = the meals tab`);
      const menu = navFor({ ...who, machines: [] }).flatMap((g) => g.items.map((i) => i.id));
      assert.equal(menu.includes("meals"), canTab(who, "meals"), `${roles} ${modules}: the Today menu item`);
      const tile = SHORTCUTS.find((x) => x.id === "meals")!;
      assert.equal(shortcutAllowed(who, tile), canTab(who, "meals"), `${roles} ${modules}: the home shortcut`);
    }
  }
  assert.equal(canOpen({ role: "operator", roles: [], modules: ALL_MODULES }, "/meals"), false, "a worker: never (their meal button stays on the stations)");
  assert.equal(manageRedirect("trucks"), "/dispatch?view=settings");
  assert.ok(!MANAGE_GROUPS.some((g) => (g.id as string) === "daily"), "the temporary daily-work group is gone");
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "people")!.items.map((i) => i.id), ["people"]);
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "connect")!.items.map((i) => i.id), ["inbox", "notify", "wasign", "hash", "bots"]);
  assert.ok(MANAGE_GROUPS.find((g) => g.id === "modules")!.items.some((i) => i.id === "meals"), "the meals settings stay in modules");
  // הטלפון: /dispatch ו־/meals מסכי טלפון; הגדרות הארוחות נפתחות בטלפון כמו קודם
  assert.ok(phoneScreen("/dispatch") && phoneScreen("/meals"));
  assert.equal(manageOpensOnPhone("meals"), true);
  // המסכים
  const dispatch = readFileSync("src/routes/_app/dispatch.tsx", "utf8");
  assert.match(dispatch, /"settings"\]/, "?view=settings is a view");
  assert.match(dispatch, /view === "settings" \? \([\s\S]*?<TrucksPanel \/>/);
  assert.doesNotMatch(dispatch, /tab: "trucks"/);
  const trucks = readFileSync("src/components/trucks-panel.tsx", "utf8");
  assert.doesNotMatch(trucks, /AgentPhonesCard|WaSignSettingsPanel/, "the two moved cards are not in the truck settings");
  assert.match(trucks, /<LogisticsBotCard \/>/, "the bot key stays with the trucks");
  assert.match(trucks, /<TruckSettingsForm \/>/);
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  assert.match(page, /shownTab === "wasign" \? <WaSignSettingsPanel \/>/);
  assert.doesNotMatch(page, /TrucksPanel/);
  for (const file of ["src/components/day-plan-panel.tsx", "src/components/downloads.tsx"]) assert.doesNotMatch(readFileSync(file, "utf8"), /tab: "trucks"/, `${file}: links to the new place`);
  // ארוחות: /meals = ההזמנות של היום, אחרי סגירה והדוח; ההגדרות בלעדיהם, עם קישור
  // the route file is only the address (a module socket, scripts/module-boundary.test.mjs); the screen is the module's own page
  assert.match(readFileSync("src/routes/_app/meals.tsx", "utf8"), /component: MealsDailyPage/);
  const meals = readFileSync("src/modules/meals/ui/daily-page.tsx", "utf8");
  for (const part of ["MealsToday", "LateMeals", "MealsMonth"]) assert.match(meals, new RegExp(`<${part} />`), part);
  const admin = readFileSync("src/modules/meals/ui/admin.tsx", "utf8");
  assert.doesNotMatch(admin, /<MealsToday|<LateMeals|<Month|function Month/);
  assert.match(admin, /<Link to="\/meals"/);
  for (const part of ["<Menu ", "<ReadMenu ", "<Bot ", "<MealFaxPanel />", "<MealsAutomationPanel />", "<Cutoff ", "<People "]) assert.ok(admin.includes(part), `the settings keep ${part}`);
  assert.deepEqual(activeOf("/meals"), { group: "today", item: "meals" });
  assert.deepEqual(activeOf("/manage", { tab: "meals" }), { group: "plant", item: "settings" });
  // התפעול (עובד הוואטסאפ, תור ההודעות) ממשיך להגדרות — שם האוטומציה
  assert.match(readFileSync("src/modules/ops_center/server/ops-center.server.ts", "utf8"), /kind: "workerDown"[^\n]*href: "\/manage\?tab=meals"/);
});

// שלב 6 (הבעלים 14.12.2026): איחודים קטנים. מודולים + המנוי שלי — דף אחד; חותמת המפעל (מ"עובדים") ← "פרטי המפעל במסמכים"; שעות העבודה
// (מ"שלבים") ← פריט "שעות עבודה" במפעל; /setup/numbering ← "מספור" במפעל, /setup/import ← "ייבוא לקוחות ופריטים" במכירות (אותם רכיבים;
// המסכים הישנים נשארים). כל חלק — לאותם תפקידים כמו קודם; ‎?tab=subscription‎ נפתח ב־modules
test("phase 6: modules + subscription one page, the stamp with the plant identity, work hours / numbering / import as items — each for exactly who saw it before; old links keep working", () => {
  for (const modules of [ALL_MODULES, [], ["meals"]]) {
    for (const roles of ROLES) {
      const who = manager(roles, modules);
      assert.equal(canTab(who, "modules"), canTab(who, "subscription"), `${roles}: one page = the same people (owner)`);
      // החותמת: הייתה בתוך "עובדים" לבעלים בלבד; עכשיו בתוך "פרטי המפעל" — עדיין לבעלים בלבד (ובעלים רואה את identity)
      if (roles.includes("owner")) assert.ok(canTab(who, "identity") && canTab(who, "people"), `${roles}: the owner sees both`);
      assert.equal(canTab(who, "workhours"), canTab(who, "stages"), `${roles}: work hours = who saw stages`);
      assert.equal(canTab(who, "numbering"), canOpen(who, "/setup/numbering"), `${roles}: numbering = /setup/numbering`);
      assert.equal(canTab(who, "import"), canOpen(who, "/setup/import"), `${roles}: import = /setup/import`);
    }
  }
  assert.equal(manageRedirect("subscription"), "/manage?tab=modules");
  assert.equal(manageTabOfLink("/manage?tab=modules"), "modules", "inside settings: no reload");
  assert.equal(manageTabOfLink("/setup/numbering"), "numbering", "the setup bar opens numbering in place");
  assert.equal(manageTabOfLink("/setup/import"), "import");
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "plant")!.items.map((i) => i.id), ["identity", "workhours", "numbering", "stages"]);
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "sales")!.items.map((i) => i.id), ["price", "import"]);
  assert.deepEqual(MANAGE_GROUPS.find((g) => g.id === "modules")!.items.map((i) => i.id), ["modules", "meals", "attendance"]);
  assert.equal(defaultManageTab(manager(["prepress"])), "stages", "prepress still lands on stages");
  // המסכים
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  const branch = (tab: string) => page.slice(page.indexOf(`shownTab === "${tab}" ? (`), page.indexOf(") : null}", page.indexOf(`shownTab === "${tab}" ? (`)));
  assert.match(branch("modules"), /<SubscriptionPanel \/>[\s\S]*<ModulesPanel \/>/);
  assert.match(branch("identity"), /<PlantProfileSettings \/>[\s\S]*hasRole\(profile, "owner"\) \? <PlantStampCard \/>/);
  assert.match(page, /shownTab === "workhours" \? <WorkHoursTab \/>/);
  assert.match(page, /shownTab === "numbering" \? <NumberingStep \/>/);
  assert.match(page, /shownTab === "import" \? <ImportStep \/>/);
  assert.match(page, /const movedLink = moved \? manageLinkOf\(moved\) : null;/);
  assert.doesNotMatch(readFileSync("src/components/manage-people.tsx", "utf8"), /PlantStampCard|setPlantStamp/, "the stamp left people");
  assert.doesNotMatch(readFileSync("src/components/manage-stages.tsx", "utf8"), /<WorkHoursCard/, "work hours left stages");
  assert.match(readFileSync("src/lib/mes/api/coc.ts", "utf8"), /setPlantStamp[\s\S]{0,400}requireRole\(member, "owner"\)/, "the server keeps the stamp the owner's");
  // המסכים הישנים עובדים כמו קודם
  assert.match(readFileSync("src/routes/_app/setup_.numbering.tsx", "utf8"), /<NumberingStep \/>/);
  assert.match(readFileSync("src/routes/_app/setup_.import.tsx", "utf8"), /<ImportStep \/>/);
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  const ids = (q: string) => filterManage(owner, q, (e) => entryText(e, T.t)).flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(ids("מנוי"), ["modules"]);
  assert.deepEqual(ids("מספור"), ["numbering"]);
  assert.deepEqual(ids("ייבוא"), ["import"]);
  assert.deepEqual(filterManage(owner, "numbering", (e) => entryText(e, makeT("en").t)).flatMap((g) => g.items.map((i) => i.id)), ["numbering"], "the English book");
});

// שלב 7 (הבעלים 14.12.2026): הגדרות קליטת המייל במקום אחד. "תיבת הזמנות" הוא הבית שלהן, בחלקים (?sec=): החיבור והסינון, סיווג השולחים
// (היה ‎?tab=partners‎), הסיכום והדיוק, ולבעלים — הלמידה והבוטים (ארבעת הכרטיסים שהיו בראש /approvals). אותם אנשים רואים בדיוק את
// אותו דבר כמו קודם; /approvals נשאר התור בלבד, עם קישור אחד להגדרות למי שרואה אותן; ‎?tab=partners‎ נפתח בסיווג השולחים
test("phase 7: mail-intake settings in one place — the order inbox holds the Gmail box, filter rules, digest / accuracy, sender sorting and the owner's four /approvals cards, each for exactly who saw it before; ?tab=partners → inbox&sec=senders; /approvals is the queue with one link", () => {
  for (const modules of [ALL_MODULES, [], ["meals"]]) {
    for (const roles of ROLES) {
      const who = manager(roles, modules);
      const parts = inboxSectionsFor(who);
      // לפני: הלשונית inbox (Gmail, סיכום, דיוק, כללים) = canTab(inbox); הלשונית partners = canTab(partners); ארבעת הכרטיסים ב־/approvals
      // = queueSettings.owner, כלומר הבעלים (שתמיד פותח את /approvals)
      assert.equal(parts.includes("mail"), canTab(who, "inbox"), `${roles} ${modules}: mail`);
      assert.equal(parts.includes("report"), canTab(who, "inbox"), `${roles} ${modules}: report`);
      assert.equal(parts.includes("senders"), canTab(who, "partners"), `${roles} ${modules}: senders = who saw the partners tab`);
      assert.equal(parts.includes("learning"), roles.includes("owner") && canOpen(who, "/approvals"), `${roles} ${modules}: learning = the owner of /approvals`);
      // לא נוסף לאף אחד פריט: מי שרואה חלק רואה את הלשונית, ולהפך
      assert.equal(parts.length > 0, canTab(who, "inbox"), `${roles}: the item`);
    }
  }
  assert.deepEqual([...INBOX_SECTIONS], ["mail", "senders", "report", "learning"]);
  assert.deepEqual(inboxSectionsFor(manager(["owner"])), ["mail", "senders", "report", "learning"]);
  assert.deepEqual(inboxSectionsFor(manager(["admin"])), ["mail", "senders", "report"], "admin: what admin saw, never the owner's cards");
  for (const roles of [["sales"], ["production"], ["prepress"], ["print"]] as ManagerRole[][]) assert.deepEqual(inboxSectionsFor(manager(roles)), [], roles.join());
  assert.deepEqual(inboxSectionsFor({ role: "manager", roles: ["owner"], partnerId: "p1" }), [], "a supplier user: nothing");
  assert.deepEqual(inboxSectionsFor({ role: "operator", roles: [] }), []);
  // החלק שמוצג: מה שבכתובת אם מותר, אחרת הראשון — admin שמקבל קישור ל־learning רואה את החיבור, לא את כרטיסי הבעלים
  assert.equal(inboxSectionShown(manager(["admin"]), "learning"), "mail");
  assert.equal(inboxSectionShown(manager(["owner"]), "learning"), "learning");
  assert.equal(inboxSectionShown(manager(["owner"]), "senders"), "senders");
  assert.equal(inboxSectionShown(manager(["owner"]), undefined), "mail");
  assert.equal(inboxSectionShown(manager(["sales"]), "mail"), undefined);
  // ‎?tab=partners‎: נפתח בתוך ההגדרות, בסיווג השולחים; "סיווג שולחי מיילים" כבר לא פריט בעמודה
  assert.equal(manageRedirect("partners"), "/manage?tab=inbox&sec=senders");
  assert.deepEqual(manageLinkOf("/manage?tab=inbox&sec=senders"), { tab: "inbox", sec: "senders" });
  assert.equal(manageTabOfLink("/manage?tab=inbox&sec=senders"), "inbox");
  assert.deepEqual(manageLinkOf("/manage?tab=inbox"), { tab: "inbox" });
  assert.equal(manageLinkOf("/manage?tab=hash&sec=senders"), null, "a section only on the inbox");
  assert.equal(manageLinkOf("/manage?tab=inbox&sec=nope"), null);
  assert.ok(REDIRECT_TABS.includes("partners"));
  assert.ok(!MANAGE_GROUPS.flatMap((g) => g.items).some((i) => i.id === "partners"), "the emptied item left the column");
  // המסך: ?sec= בכתובת, ההפניה פותחת את החלק (ושומרת עוגן), כל רכיב בחלק שלו
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  assert.match(page, /validateSearch: \(s: Record<string, unknown>\): \{ tab\?: Tab; sec\?: InboxSection \}/);
  assert.match(page, /void navigate\(\{ search: \{ tab: movedTab, \.\.\.\(movedSec \? \{ sec: movedSec \} : \{\}\) \}, \.\.\.\(hash \? \{ hash \} : \{\}\), replace: true \}\)/);
  const inbox = page.slice(page.indexOf("function InboxTab("), page.indexOf("\n}\n", page.indexOf("function InboxTab(")));
  const part = (sec: string) => inbox.slice(inbox.indexOf(`shown === "${sec}" ? (`), inbox.indexOf(") : null}", inbox.indexOf(`shown === "${sec}" ? (`)));
  assert.match(inbox, /const parts = inboxSectionsFor\(profile\);/);
  assert.match(part("mail"), /<GmailInboxPanel \/>[\s\S]*<MailRulesPanel \/>/);
  assert.match(part("senders"), /<PartnersPanel \/>/);
  assert.match(part("report"), /<IntakeDigestPanel \/>[\s\S]*<IntakeAccuracyPanel \/>/);
  assert.match(part("learning"), /<InboxLearningCards \/>/);
  const cards = readFileSync("src/components/manage-inbox-learning.tsx", "utf8");
  for (const card of ["IntakeBotKey", "IntakeTriagePanel", "IntakeMemoryPanel", "IntakeModelPanel"]) assert.match(cards, new RegExp(`<${card} />`), card);
  assert.doesNotMatch(page, /shownTab === "partners"/);
  // /approvals: התור בלבד — אף כרטיס הגדרות, וקישור אחד "הגדרות הקליטה ←" למי שרואה את ההגדרה (לבעלים — ישר ללמידה ובוטים)
  const approvals = readFileSync("src/routes/_app/approvals.tsx", "utf8");
  assert.doesNotMatch(approvals, /IntakeBotKey|IntakeTriagePanel|IntakeMemoryPanel|IntakeModelPanel/, "no settings card in the queue");
  assert.match(approvals, /const settingsLink = canTab\(profile, "inbox"\) \? \{ tab: "inbox" as const, \.\.\.\(queueSet\?\.owner \? \{ sec: "learning" as const \} : \{\}\) \} : null;/);
  assert.match(approvals, /<Link to="\/manage" search=\{settingsLink\}[^>]*>\s*\{t\("approvals\.settingsLink"\)\}/);
  assert.equal(he["approvals.settingsLink"], "הגדרות הקליטה ←");
  // השרת לא השתנה: ארבעת הכרטיסים — בעלים בלבד; סיווג השולחים — כמו קודם
  const mail = readFileSync("src/lib/mes/api/mail.ts", "utf8");
  for (const fn of ["intakeBotKey", "intakeNoticesKey", "intakeTriageMode", "intakeItemMemory", "intakeModelChoice", "intakeLearningCapture"]) {
    const at = mail.indexOf(`export const ${fn} = createServerFn`);
    assert.ok(at > 0, fn);
    assert.match(mail.slice(at, mail.indexOf("export const", at + 10)), /requireRole\(member, "owner"\)|requireOwner|"owner"/, `${fn}: the owner's on the server`);
  }
  // החיפוש: "תיבת הזמנות" נמצאת גם לפי סיווג השולחים והלמידה
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  const ids = (q: string) => filterManage(owner, q, (e) => entryText(e, T.t)).flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(ids("סיווג שולחים"), ["inbox"]);
  assert.deepEqual(ids("ספקים"), ["inbox"]);
  assert.deepEqual(ids("זיכרון"), ["inbox"]);
});

// שלב 7 (הבעלים 14.12.2026): "בוטים ומפתחות" — רשימה אחת של כל מפתח בוט שקיים, לכל שורה מצב, מי מנהל וקישור למקום שבו הכרטיס שלו
// נמצא (אין עורך שני). שורה — למי שרואה את הכרטיס שם; הפריט — למי שיש לו לפחות שורה; הבעלים רואה הכול
test("phase 7: bots and keys — one list of every bot key that exists (gf?_ keys made anywhere in src), each row for exactly who sees its card where it is managed, a link there and no second key editor; the item shows for whoever has a row; the owner sees all", () => {
  assert.deepEqual(BOT_KEYS.map((b) => b.id), ["intake", "intakeNotices", "logistics", "dies", "meals", "mealsWorker"]);
  // כל מפתח בוט שהשרת יוצר (`gf?_${randomBytes…}`) — ברשימה, ורק הם
  const made = new Set<string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) for (const m of readFileSync(path, "utf8").matchAll(/`(gf[a-z]_)\$\{randomBytes/g)) made.add(m[1]!);
    }
  };
  walk("src");
  assert.deepEqual([...made].sort(), BOT_KEYS.map((b) => b.prefix).sort(), "every bot key the server makes is listed");
  const row = (id: string) => BOT_KEYS.find((b) => b.id === id)!;
  for (const modules of [ALL_MODULES, [], ["meals"]]) {
    for (const roles of ROLES) {
      const who = manager(roles, modules);
      const mine = botKeysFor(who).map((b) => b.id);
      const owner = roles.includes("owner");
      // לפני: מפתח בוט הקליטה ובוט ההודעות — בראש /approvals לבעלים; הלוגיסטיקה — בהגדרות המשאיות (כל מי שפותח /dispatch); המבלטים —
      // ב־/dies לבעלים בלבד; הארוחות ו־worker הוואטסאפ — בהגדרות הארוחות (canTab meals)
      assert.equal(mine.includes("intake"), owner, `${roles} ${modules}: intake`);
      assert.equal(mine.includes("intakeNotices"), owner, `${roles} ${modules}: notices`);
      assert.equal(mine.includes("logistics"), canOpen(who, "/dispatch"), `${roles} ${modules}: logistics`);
      assert.equal(mine.includes("dies"), owner && canOpen(who, "/dies"), `${roles} ${modules}: dies`);
      assert.equal(mine.includes("meals"), canTab(who, "meals"), `${roles} ${modules}: meals`);
      assert.equal(mine.includes("mealsWorker"), canTab(who, "meals"), `${roles} ${modules}: meals worker`);
      // הפריט: בדיוק למי שיש לו שורה
      assert.equal(canTab(who, "bots"), mine.length > 0, `${roles} ${modules}: the item = has a row`);
      // הקישור של כל שורה נפתח לו (לשונית / חלק שהוא רואה, או מסך שהוא פותח)
      for (const bot of botKeysFor(who)) {
        const inside = manageLinkOf(bot.to);
        if (inside) {
          assert.ok(canTab(who, inside.tab), `${roles}: ${bot.id} → ${bot.to}`);
          if (inside.sec) assert.ok(inboxSectionsFor(who).includes(inside.sec), `${roles}: ${bot.id} → ${inside.sec}`);
        } else assert.ok(canOpen(who, bot.to.split("?")[0]!), `${roles}: ${bot.id} → ${bot.to}`);
      }
    }
  }
  assert.deepEqual(botKeysFor(manager(["owner"])).map((b) => b.id), BOT_KEYS.map((b) => b.id), "the owner sees all");
  assert.deepEqual(botKeysFor(manager(["admin"])).map((b) => b.id), ["logistics", "meals", "mealsWorker"]);
  assert.deepEqual(botKeysFor(manager(["admin"], [])).map((b) => b.id), ["logistics"], "meals off: its two rows go");
  assert.deepEqual(botKeysFor(manager(["production"])).map((b) => b.id), ["logistics"]);
  for (const roles of [["sales"], ["prepress"], ["print"]] as ManagerRole[][]) assert.deepEqual(botKeysFor(manager(roles)), [], roles.join());
  assert.deepEqual(botKeysFor({ role: "manager", roles: ["owner"], partnerId: "p1" }), []);
  // מי מנהל = מה שהשרת בודק
  assert.deepEqual(Object.fromEntries(BOT_KEYS.map((b) => [b.id, b.manages])), { intake: [], intakeNotices: [], logistics: ["admin"], dies: [], meals: ["admin"], mealsWorker: [] });
  assert.match(readFileSync("src/lib/mes/api/deliveries.ts", "utf8"), /function botAdmin[\s\S]{0,120}hasRole\(member, "owner", "admin"\)/);
  assert.match(readFileSync("src/lib/mes/api/dies.ts", "utf8"), /function diesBotOwner[\s\S]{0,80}hasRole\(member, "owner"\)/);
  assert.match(readFileSync("src/modules/meals/api.ts", "utf8"), /export const createMealBotKey[\s\S]{0,300}adminOf\(context\.userId\)/);
  assert.match(readFileSync("src/modules/meals/automation-api.ts", "utf8"), /export const createMealsWorkerKey[\s\S]{0,300}requireRole\(m, "owner"\)/);
  // כל קישור מוביל לכרטיס שבאמת שם
  assert.equal(row("intake").to, "/manage?tab=inbox&sec=learning");
  assert.equal(row("logistics").to, "/dispatch?view=settings");
  assert.match(readFileSync("src/components/trucks-panel.tsx", "utf8"), /<LogisticsBotCard \/>/);
  assert.match(readFileSync("src/routes/_app/dies.tsx", "utf8"), /profile\.roles\?\.includes\("owner"\) && shownTab === "stock" \? <DiesBotCard \/>/);
  const meals = readFileSync("src/modules/meals/ui/admin.tsx", "utf8");
  assert.match(meals, /<Bot view=\{view\}/);
  assert.match(meals, /<MealsAutomationPanel \/>/);
  // המסך: רשימה בלבד — אין יצירה / ביטול של מפתח, רק קריאות המצב של הכרטיסים
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  assert.match(page, /shownTab === "bots" \? <BotKeysPanel onOpen=\{setTab\} slots=\{mealsSlots\(profile\)\} \/>/);
  const list = readFileSync("src/components/manage-bots.tsx", "utf8");
  assert.match(list, /const bots = botKeysFor\(profile\);/);
  assert.doesNotMatch(list, /create[A-Za-z]*Key|revoke[A-Za-z]*Key|action: "(create|revoke)"/, "no second key editor");
  assert.match(list, /intakeBotKey\(\{ data: \{ action: "status" \} \}\)/);
  const state = meals.slice(meals.indexOf("export function MealsBotState"), meals.indexOf("\n}\n", meals.indexOf("export function MealsBotState")));
  assert.doesNotMatch(state, /create|revoke/);
  // החיפוש
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  const ids = (q: string) => filterManage(owner, q, (e) => entryText(e, T.t)).flatMap((g) => g.items.map((i) => i.id));
  assert.deepEqual(ids("מפתחות"), ["bots"]);
  assert.deepEqual(filterManage(owner, "bot key", (e) => entryText(e, makeT("en").t)).flatMap((g) => g.items.map((i) => i.id)), ["bots"], "the English book");
  for (const bot of BOT_KEYS) for (const part of ["n", "d", "w"]) {
    assert.ok((he as Record<string, string>)[`bots.${part}.${bot.id}`]?.trim(), `he bots.${part}.${bot.id}`);
    assert.ok((en.ui as Record<string, string>)[`bots.${part}.${bot.id}`]?.trim(), `en bots.${part}.${bot.id}`);
  }
});

// הבעלים 14.12.2026 (צילום של ‎?tab=agents‎): "מסך מיותר יכול להיות בתוך כרטיס העובד אם מסומן שהוא סוכן מכירות". הפריט "טלפוני סוכני
// מכירות" ירד; הקישור הישן פותח את העובדים; בכרטיס של סוכן (סומן, תפקיד מכירות, או סוכן של לקוחות) — שדה הטלפון, שנשמר לפי העובד.
test("the owner 14.12: the agent phones item is gone, its old link opens people, and the phone is a field in a sales agent's employee card (saved by the employee, not the name)", () => {
  assert.equal(manageRedirect("agents"), "/manage?tab=people");
  assert.ok(REDIRECT_TABS.includes("agents"));
  for (const roles of ROLES) assert.ok(!manageGroupsFor(manager(roles)).some((g) => g.items.some((i) => i.id === "agents")), `${roles}: no item`);
  const T = makeT("he");
  const owner = manageGroupsFor(manager(["owner"]));
  const found = filterManage(owner, "טלפון סוכן", (e) => entryText(e, T.t)).flatMap((g) => g.items.map((i) => i.id));
  assert.ok(found.includes("people"), `searching the agent phone finds the employees (${found})`);
  const page = readFileSync("src/routes/_app/manage.tsx", "utf8");
  assert.doesNotMatch(page, /AgentPhonesCard|agent-phones-card/);
  const card = readFileSync("src/components/manage-people.tsx", "utf8");
  assert.match(card, /\{isAgent \|\| person\.agentCustomers > 0 \? <AgentPhoneField person=\{person\}/, "shown for a sales agent or the agent of customers");
  assert.match(card, /setAgentPhone\(\{ data: \{ userId: person\.userId,/, "saved by the employee");
  const people = readFileSync("src/lib/mes/api/people.ts", "utf8");
  assert.match(people, /m\.phone,/);
  assert.match(people, /c\.agent_user_id = m\.user_id\) as agent_customers/);
});

// הבעלים 14.12.2026 (צילום של ‎?tab=servers‎, "הקוד מוצג מבולגן"): השורה "הקוד לאשף: TBP-67BM" כולה ב־dir="ltr" — הדפדפן הפך את
// הסדר ("TBP-67BMהקוד לאשף: 3"). התווית בכיוון של המסך, הקוד לבד בתוך <bdi dir="ltr"> במונו, עם כפתור העתקה.
test("the owner 14.12: the pairing code on the servers item is its own left-to-right element in monospace, next to a label in the screen's direction, with a copy button", () => {
  const panel = readFileSync("src/components/servers-panel.tsx", "utf8");
  assert.match(panel, /<bdi dir="ltr" className="[^"]*font-mono[^"]*" data-testid="server-code">\s*\{code\.code\}\s*<\/bdi>/, "only the code is left-to-right");
  assert.doesNotMatch(panel, /dir="ltr"[^>]*>\s*\{t\("srv\.code/, "no Hebrew text inside a left-to-right element");
  assert.match(panel, /navigator\.clipboard\?\.writeText\(code\.code\)/, "copy button");
  const T = makeT("he");
  assert.doesNotMatch(T.t("srv.codeLabel"), /\{code\}/, "the label carries no code");
  assert.match(T.t("srv.codeLabel"), /[א-ת]/);
});
