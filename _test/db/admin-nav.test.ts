// תפריט הניהול במחשב (בעלים + Grok, 25.10.2026): הקבוצות והפריטים לפי תפקיד, היעד של כל אייקון, הפריט המסומן בכל
// כתובת, איפה אין תפריט, מתי הנקודה דולקת, והשמות בעברית ובאנגלית. כללים בלבד — בלי מסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { activeOf, dotOn, itemCount, NAV, navFor, showsFrame, todayHome, workerHome } from "@/lib/mes/rules/admin-nav";
import type { ManagerRole } from "@/lib/mes/rules/roles";

const manager = (...roles: ManagerRole[]) => ({ role: "manager" as const, roles, machines: [], modules: ["meals"] });
const shown = (roles: ManagerRole[]) =>
  Object.fromEntries(navFor(manager(...roles)).map((g) => [g.id, { target: g.target + (g.targetSearch ? `?tab=${g.targetSearch.tab}` : ""), items: g.items.map((i) => i.id) }]));

test("menu by role (owner + Grok, 25.10): five groups, only what the role may open (canOpen as today), an empty group is not shown; each icon opens its group's home — or the first item the role has", () => {
  // תקלות (הבעלים 10.12.2026): בעלים ואדמיניסטרציה רואים את "תקלות" אחרי מרכז התפעול
  const owner = shown(["owner"]);
  assert.deepEqual(Object.keys(owner), ["today", "jobs", "floor", "docs", "plant"]);
  // הזמנות (הבעלים 14.12.2026, הגדרות חלופה A שלב 4): הטבלה יצאה מההגדרות למסך /orders, ליד "פתיחת הזמנה" — אדמיניסטרציה ובעלים
  assert.deepEqual(owner.today, { target: "/floor", items: ["order", "orders", "approvals", "tasks", "ops", "incidents", "brief", "inbox", "meals"] });
  assert.deepEqual(owner.jobs, { target: "/lookup", items: ["open", "wizard", "release", "lookup", "printed"] });
  assert.deepEqual(owner.floor, { target: "/centers", items: ["queues", "live", "gantt", "chart"] });
  assert.deepEqual(owner.docs, { target: "/ship", items: ["quote", "customers", "items", "ship", "hash", "scan", "sign", "price"] });
  assert.deepEqual(owner.plant, { target: "/manage", items: ["dies", "inks", "prepress", "settings", "learn", "trial"] });

  const admin = shown(["admin"]);
  // ארוחות (בעלים 15.11): אדמיניסטרציה ובעלים בלבד
  assert.deepEqual(admin.today!.items, ["order", "orders", "approvals", "tasks", "ops", "incidents", "brief", "inbox", "meals"]);
  // שחרור (בעלים 16.11: "כן" — גם למנהל אדמיניסטרציה)
  assert.deepEqual(admin.jobs!.items, ["open", "wizard", "release", "lookup", "printed"]);
  assert.deepEqual(admin.floor!.items, ["queues", "live"]);
  assert.deepEqual(admin.docs!.items, ["customers", "items", "ship", "hash", "scan", "sign"]);
  assert.deepEqual(admin.plant!.items, ["settings", "learn"]);

  const production = shown(["production"]);
  assert.deepEqual(production.today!.items, ["tasks", "brief"]);
  assert.deepEqual(production.jobs!.items, ["open", "wizard", "release", "lookup", "printed"]);
  assert.deepEqual(production.floor!.items, ["queues", "live", "gantt", "chart"]);
  // פריטים (בעלים 25.10.2026): ייצור וקדם דפוס פותחים פקעות — גם הפריטים שלהן
  assert.deepEqual(production.docs, { target: "/items", items: ["items", "scan", "sign"] }, "no delivery notes — the first item it has; the warehouse manager signs notes");
  assert.deepEqual(production.plant!.items, ["dies", "settings", "learn"]);

  const sales = shown(["sales"]);
  assert.deepEqual(Object.keys(sales), ["today", "jobs", "docs", "plant"], "no floor group for sales only");
  // פתיחת הזמנה — גם למנהל מכירות, ללקוחות שלו (בעלים 1.11.2026, הזמנה חוזרת מחשבשבת: "שתי האפשרויות")
  assert.deepEqual(sales.today, { target: "/", items: ["order", "tasks"] }, "sales-only: /floor is not theirs — today is the home screen");
  // דוחות חשבשבת (בעלים 1.11.2026): גם לסוכן — רק הלקוחות שלו
  assert.deepEqual(sales.docs, { target: "/quote", items: ["quote", "customers", "items", "hash", "price"] });
  // owner 25.10: "מנהל מכירות צריך לראות שאילתא"
  assert.deepEqual(sales.jobs, { target: "/lookup", items: ["lookup"] }, "sales sees the job lookup");
  assert.deepEqual(sales.plant!.items, ["settings", "learn"]);

  const print = shown(["print"]);
  assert.deepEqual(Object.keys(print), ["today", "jobs", "floor", "plant"], "no documents for print");
  assert.deepEqual(print.plant, { target: "/inks", items: ["inks", "learn"] }, "no plant settings — the first item it has");

  const prepress = shown(["prepress"]);
  assert.deepEqual(Object.keys(prepress), ["today", "jobs", "floor", "docs", "plant"]);
  assert.deepEqual(prepress.docs, { target: "/items", items: ["items"] });
  // ניהול → שלבים גם לקדם דפוס (בעלים 2.11.2026): "הגדרות" ומשם לשונית השלבים
  assert.deepEqual(prepress.plant, { target: "/manage", items: ["dies", "inks", "prepress", "settings", "learn"] });

  assert.deepEqual(navFor({ role: "operator", roles: [], machines: [] }), [], "a worker has no menu");
  assert.equal(todayHome(manager("owner")), "/floor");
});

test("a worker on the home address (owner 2.11: \"במסכי העובדים אין צורך במסך המקדים מיד להכניס לבחירת התחנה\"): straight to choosing a station; a worker marked sales agent with no machine has no station to choose, so the reports", () => {
  const machines = [{ id: "m1", name: "KBA", centerId: "print" }];
  assert.equal(workerHome({ role: "operator", machines }), "/centers");
  assert.equal(workerHome({ role: "operator", machines: [] }), "/centers", "no machines yet: the screen that says so");
  assert.equal(workerHome({ role: "operator", machines, salesAgent: true }), "/centers");
  assert.equal(workerHome({ role: "operator", machines: [], salesAgent: true }), "/hash");
});

test("where you are (Grok's table): every screen marks its group and item — deep screens included; /manage by its tab; the station has no menu", () => {
  const cases: [string, Record<string, string>, string | null][] = [
    ["/", {}, "today:"],
    ["/floor", {}, "today:"],
    ["/order", {}, "today:order"],
    ["/items", {}, "docs:items"],
    ["/order-print/26%2F00012", {}, "today:order"],
    ["/approvals", {}, "today:approvals"],
    ["/tasks", { tab: "mine" }, "today:tasks"],
    ["/brief", {}, "today:brief"],
    ["/manage", { tab: "inbox" }, "today:inbox"],
    ["/open", {}, "jobs:open"],
    ["/release", {}, "jobs:release"],
    ["/lookup", { q: "245353" }, "jobs:lookup"],
    ["/route/w1", {}, "jobs:lookup"],
    ["/sheet/w1", {}, "jobs:lookup"],
    ["/traits/w1", {}, "jobs:lookup"],
    ["/printed", {}, "jobs:printed"],
    ["/centers", {}, "floor:queues"],
    ["/queue/print", {}, "floor:queues"],
    ["/live/die", {}, "floor:live"],
    ["/gantt", {}, "floor:gantt"],
    ["/chart", {}, "floor:chart"],
    ["/quote", {}, "docs:quote"],
    ["/customers", {}, "docs:customers"],
    ["/ship", {}, "docs:ship"],
    ["/hash", { v: "customer" }, "docs:hash"],
    ["/ship/abc", {}, "docs:ship"],
    ["/ship/print", {}, "docs:ship"],
    ["/ship-scan", {}, "docs:scan"],
    ["/trace/245353-2", {}, "docs:scan"],
    ["/manage", { tab: "price" }, "docs:price"],
    ["/manage", { tab: "stages" }, "plant:settings"],
    ["/manage", {}, "plant:settings"],
    ["/dies", {}, "plant:dies"],
    ["/inks", {}, "plant:inks"],
    ["/die-layout", {}, "plant:prepress"],
    ["/learn", {}, "plant:learn"],
    ["/trial-plants", {}, "plant:trial"],
    ["/station/w1", {}, null],
  ];
  for (const [path, search, want] of cases) {
    const got = activeOf(path, search);
    assert.equal(got ? `${got.group}:${got.item ?? ""}` : null, want, path);
  }
  const owner = { role: "manager" as const, roles: ["owner" as const] };
  assert.equal(showsFrame(owner, "/lookup"), true);
  assert.equal(showsFrame(owner, "/station/w1"), false, "no menu at the station, even at 1440");
  assert.equal(showsFrame({ role: "operator", roles: [] }, "/centers"), false, "a worker never");
});

test("the dot on Today (Grok): what the role sees — late, awaiting approval, an overdue task; nothing → no dot; the panel shows each count beside its item", () => {
  assert.equal(dotOn(null), false);
  assert.equal(dotOn({ late: 0, waiting: 0, overdue: 0 }), false);
  assert.equal(dotOn({ late: 1, waiting: 0, overdue: 0 }), true);
  assert.equal(dotOn({ late: 0, waiting: 2, overdue: 0 }), true);
  assert.equal(dotOn({ late: 0, waiting: 0, overdue: 1 }), true);
  const dot = { late: 1, waiting: 3, overdue: 2 };
  assert.deepEqual(["approvals", "brief", "tasks", "order"].map((id) => itemCount(dot, id)), [3, 1, 2, 0]);
});

test("the frame in two languages (owner 25.10: \"הכל צריך להיות מותאם גם לאנגלית\"): every group and item has a Hebrew and an English name, none empty, none repeated in its group", () => {
  for (const group of NAV) {
    for (const lang of ["he", "en"] as const) {
      assert.ok(group.label[lang].trim(), `${group.id} ${lang}`);
      const names = group.items.map((item) => item.label[lang].trim());
      assert.ok(names.every(Boolean), `${group.id} ${lang} items`);
      assert.equal(new Set(names).size, names.length, `${group.id} ${lang} names repeat`);
    }
    assert.ok(/[א-ת]/.test(group.label.he) && /^[A-Za-z ]+$/.test(group.label.en));
  }
  assert.deepEqual(NAV.map((g) => g.label.en), ["Today", "Jobs", "Floor", "Documents", "Plant"]);
});

test("todayDot (Grok 25.10): what each role sees — awaiting approval only for who sees approvals, late only for who sees delivery risk, their own overdue tasks; a task due today or later, or done, does not count", async () => {
  const { raw, asUser } = await import("@/lib/db");
  const api = await import("@/lib/mes/api");
  const { israelYmd } = await import("@/lib/mes/rules/dates");
  const must = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
    if (!r.ok) throw new Error(r.error);
    return r.data;
  };
  const uid = `dot-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הנקודה" }));
  const manager = async (name: string, roles: string[]) => {
    asUser(uid);
    const email = `${name}-${crypto.randomUUID().slice(0, 5)}@t.test`;
    must(await api.createOperator({ name, email, password: "12345678", role: "manager", roles: roles as never }));
    return ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
  };
  const admin = await manager("אדמין נקודה", ["admin"]);
  const print = await manager("הדפסה נקודה", ["print"]);
  const sales = await manager("מכירות נקודה", ["sales"]);
  const today = israelYmd();
  const past = "2026-01-05";
  const future = "2099-01-01";
  const box = `box-${crypto.randomUUID().slice(0, 8)}`;
  const msg = crypto.randomUUID();
  await raw(`insert into mailboxes (id, plant_id, user_id, address) values ($1, $2, 'u', 'office@dot.test')`, [box, p.plantId]);
  await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, subject, state) values ($1, $2, $3, 'g-dot', 'הזמנה', 'processed')`, [msg, p.plantId, box]);
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', '{"order":null}', 'pending')`, [crypto.randomUUID(), p.plantId, msg]);
  const task = (role: string, due: string | null, status = "todo") =>
    raw(`insert into tasks (id, plant_id, title, status, priority, assignee_role, due_date, created_by_name) values ($1, $2, $3, $4, 'normal', $5, $6, 'בדיקה')`, [crypto.randomUUID(), p.plantId, `משימה ${role} ${due}`, status, role, due]);
  await task("print", past); // עבר זמנה — של הדפסה
  await task("print", future); // עוד לא
  await task("print", today); // היום — עוד לא עבר
  await task("print", past, "done"); // נסגרה
  await task("admin", null); // בלי תאריך
  asUser(uid);
  const owner = must(await api.todayDot());
  assert.equal(owner.waiting, 1);
  assert.equal(owner.overdue, 1, "the owner sees every task: the one past due");
  assert.equal(typeof owner.late, "number");
  asUser(admin);
  assert.deepEqual(must(await api.todayDot()), { late: owner.late, waiting: 1, overdue: 0 }, "admin: approvals and delivery risk, no overdue task of theirs");
  asUser(print);
  assert.deepEqual(must(await api.todayDot()), { late: 0, waiting: 0, overdue: 1 }, "print: no approvals, no delivery risk — its own overdue task");
  asUser(sales);
  assert.deepEqual(must(await api.todayDot()), { late: 0, waiting: 0, overdue: 0 });
});
