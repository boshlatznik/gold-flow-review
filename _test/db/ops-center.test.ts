// מרכז תפעול (/ops, CTO 30.11): הכללים (אריחים, "דורש אדם", יומן הפתוחים), הנתונים מהמסד (tenant-safe, קריאה בלבד),
// הגישה (בעלים ואדמיניסטרציה בלבד), וה־GitHub: בלי טוקן קישורים, עם טוקן קריאה בלבד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as opsApi from "@/modules/ops_center/api";
import { githubView, lateJobs, opsCenter, opsItems, OPS_ALERT_URL } from "@/modules/ops_center/server/ops-center.server";
import { backupAgeMin, buildTiles, needsHuman, openCount, overall, parseLedger, type Raw } from "@/modules/ops_center/rules/ops-center";
import { AGENT_VERSION } from "@/lib/mes/rules/agent-wait";
import { GOLD_HOST_VERSION } from "@/lib/mes/rules/gold-host";
import { CONNECTOR_VERSION } from "@/lib/mes/rules/remote-printer";
import { canOpen } from "@/lib/mes/rules/roles";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant(name: string) {
  const uid = `oc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId as string;
}

const wed = new Date("2026-12-02T08:00:00Z"); // ד׳ 10:00 בישראל
const night = new Date("2026-12-02T21:30:00Z");
const ago = (min: number, at = wed) => new Date(at.getTime() - min * 60000).toISOString();
const none: Raw = { hosts: null, intake: null, production: null, shipping: null, warehouse: null, purchasing: null, hash: null, agents: null, meals: null, deploy: { buildId: "abc" }, failed: [] };
const level = (raw: Raw, id: string, at = wed) => buildTiles(raw, at).find((t) => t.id === id)!.level;

test("rules: the mail pull is red once the app's own rule says stale; waiting drafts show in 'needs a person' but colour the tile only after a day", () => {
  const intake = { mailAgeMin: 130, mailStale: true, mailConnected: true, pending: 0, pendingOldestMin: null, newToday: 4 };
  assert.equal(level({ ...none, intake }, "intake"), "bad");
  assert.equal(level({ ...none, intake: { ...intake, mailStale: false, mailAgeMin: 5 } }, "intake"), "ok");
  const fresh = { ...intake, mailStale: false, mailAgeMin: 5, pending: 3, pendingOldestMin: 120 };
  assert.equal(level({ ...none, intake: fresh }, "intake"), "ok", "a draft of two hours is ordinary work");
  assert.equal(needsHuman(buildTiles({ ...none, intake: fresh }, wed))[0]?.problem.key, "draftsWaiting");
  assert.equal(level({ ...none, intake: { ...fresh, pendingOldestMin: 30 * 60 } }, "intake"), "warn");
  assert.equal(level({ ...none, intake: { ...fresh, pendingOldestMin: 4 * 24 * 60 } }, "intake"), "bad");
});

test("rules: an agent's silence counts only in work hours; failed notes and stuck prints are red and on the person's list, red first", () => {
  const agents = { printAgents: 1, printAgeMin: 45, queuedOld: 0, failedToday: 0 };
  assert.equal(level({ ...none, agents }, "agents"), "bad");
  assert.equal(level({ ...none, agents }, "agents", night), "ok", "the plant computer sleeps at night");
  assert.equal(level({ ...none, agents: { ...agents, printAgeMin: 20 } }, "agents"), "warn");
  const hash = { syncAgeMin: 2, mode: "live", lastError: false, notesFailed: 2, notesUnsynced: 1 };
  const raw2: Raw = { ...none, hash, agents: { printAgents: 1, printAgeMin: 1, queuedOld: 3, failedToday: 0 }, production: { released: 9, openedToday: 1, doneToday: 0, stuck: 2, overdueTasks: 0 } };
  const tiles = buildTiles(raw2, wed);
  const needs = needsHuman(tiles);
  assert.deepEqual(needs.map((n) => n.problem.key), ["notesFailed", "printStuck", "stuckJobs", "notesUnsynced"], "bad before warn, in tile order inside each");
  assert.equal(overall(tiles), "bad");
  assert.equal(overall(buildTiles(none, wed)), "ok", "a tile that is off does not colour the whole");
  assert.equal(level({ ...none, failed: ["shipping"] }, "shipping"), "warn", "an unreadable area is shown, not hidden");
});

test("rules: meals — the relay silent over 30 minutes is red in 07:00-18:00 only, a job pending over 10 minutes is red always, both on the person's list", () => {
  const meals = { enabled: true, dryRun: false, lastActionAgeMin: 5, todayActions: 3, relayAgeMin: 20 * 60, pendingOld: 18 };
  const tile = (m: Partial<typeof meals>, at: Date) => buildTiles({ ...none, meals: { ...meals, ...m } }, at).find((x) => x.id === "meals")!;
  const t1 = tile({}, wed);
  assert.equal(t1.level, "bad");
  assert.equal(t1.ageMin, 20 * 60);
  assert.deepEqual(t1.problems.map((x) => x.key), ["mealsRelayStale", "mealsPending"]);
  assert.deepEqual(t1.counts.find((c) => c.key === "mealsPending"), { key: "mealsPending", n: 18 });
  assert.deepEqual(needsHuman([t1]).map((n) => n.problem.key), ["mealsRelayStale", "mealsPending"]);
  assert.deepEqual(tile({ pendingOld: 0 }, night).problems, [], "at night the worker may sleep");
  assert.equal(tile({ relayAgeMin: 30, pendingOld: 0 }, wed).level, "ok");
  assert.equal(tile({ relayAgeMin: 31, pendingOld: 0 }, wed).level, "bad");
  assert.equal(tile({ relayAgeMin: 5, pendingOld: 1 }, night).level, "bad");
  assert.equal(buildTiles({ ...none, meals: { ...meals, enabled: false } }, wed).find((x) => x.id === "meals")!.level, "off");
});

test("rules: the ledger — sections with their open boxes", () => {
  const sections = parseLedger("intro\n## מחכה להבעלים\n- [ ] א\n- [x] ב\n## ארוחות\n- [ ] ג\n## ריק\ntext only");
  assert.deepEqual(sections.map((s) => [s.title, s.items.length]), [["מחכה להבעלים", 2], ["ארוחות", 1]]);
  assert.equal(openCount(sections), 2);
});

test("github: no token = links only and no call; a token reads open alerts and the ledger, read only; a failure falls back to links", async () => {
  let calls = 0;
  const fake = (async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(init.method ?? "GET", "GET", "never a write");
    const alerts = String(url).includes("labels=ops-alert");
    return new Response(JSON.stringify(alerts ? [{ number: 7, title: "main: \"ci\" is red", html_url: "https://x/7", updated_at: "2026-12-01T00:00:00Z", body: "" }] : [{ number: 9, title: "ledger", html_url: "https://x/9", updated_at: "2026-12-01T00:00:00Z", body: "## ארוחות\n- [ ] א\n- [ ] ב\n- [x] ג" }]), { status: 200 });
  }) as unknown as typeof fetch;
  const off = await githubView({}, fake);
  assert.deepEqual(off, { read: false, alertsUrl: OPS_ALERT_URL, todoUrl: off.todoUrl });
  assert.equal(calls, 0);
  const on = await githubView({ GITHUB_OPS_TOKEN: "tok-aaaaaa1" }, fake);
  assert.ok(on.read);
  if (on.read) {
    assert.equal(on.alerts[0]!.number, 7);
    assert.equal(on.ledger?.open, 2);
    assert.equal(on.ledger?.sections[0]!.title, "ארוחות");
  }
  const failing = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
  assert.equal((await githubView({ GITHUB_OPS_TOKEN: "tok-bbbbbb2" }, failing)).read, false);
});

test("access: the owner and the administrative manager open /ops; sales, production, print, prepress and workers do not", () => {
  const mgr = (roles: string[]) => ({ role: "manager" as const, roles: roles as never });
  assert.equal(canOpen(mgr(["owner"]), "/ops"), true);
  assert.equal(canOpen(mgr(["admin"]), "/ops"), true);
  for (const r of ["sales", "production", "print", "prepress"]) assert.equal(canOpen(mgr([r]), "/ops"), false, r);
  assert.equal(canOpen({ role: "operator", roles: [] }, "/ops"), false);
});

test("data: counts and ages come from this plant only; an empty plant is all green or off; the server action refuses a worker", async () => {
  const a = await plant("אות");
  const b = await plant("אחר");
  const sql = await getSql();
  // plant A: a silent print agent, a hash agent with an error, an overdue task. plant B: its own overdue tasks — must never reach A
  await raw(`insert into print_agents (id, plant_id, name, token_hash, last_seen) values ('pa-a', $1, 'x', 'h-a', $2)`, [a, ago(50)]);
  await raw(`insert into hash_sync (plant_id, token_hash, mode, last_seen, last_error) values ($1, 'h-hs', 'live', $2, 'boom')`, [a, ago(3)]);
  await raw(`insert into tasks (id, plant_id, title, status, due_date) values ('t-a', $1, 'a', 'todo', '2026-11-01')`, [a]);
  for (const n of [1, 2, 3]) await raw(`insert into tasks (id, plant_id, title, status, due_date) values ('t-b${n}', $1, 'b', 'todo', '2026-11-01')`, [b]);

  const gh = async () => ({ read: false as const, alertsUrl: "a", todoUrl: "t" });
  const A = await opsCenter(sql, a, wed, gh);
  const find = (c: typeof A, id: string) => c.tiles.find((t) => t.id === id)!;
  assert.equal(find(A, "agents").level, "bad");
  assert.equal(find(A, "agents").ageMin, 50);
  assert.equal(find(A, "hash").ageMin, 3);
  assert.ok(find(A, "hash").problems.some((p) => p.key === "hashLastError"));
  assert.equal(find(A, "production").problems.find((p) => p.key === "overdueTasks")?.n, 1, "plant B's three overdue tasks are not counted");
  assert.equal(A.level, "bad");
  assert.ok(A.needs.some((n) => n.problem.key === "printAgentOffline"));
  assert.equal(find(A, "meals").level, "off", "no meals module: off");
  const B = await opsCenter(sql, b, wed, gh);
  assert.equal(find(B, "agents").level, "off", "plant B has no agents");
  assert.equal(find(B, "production").problems.find((p) => p.key === "overdueTasks")?.n, 3);
  // read only: the same call twice changes nothing
  const before = (await raw(`select count(*)::int as n from tasks`, [])).rows?.[0] ?? null;
  await opsCenter(sql, a, wed, gh);
  assert.deepEqual((await raw(`select count(*)::int as n from tasks`, [])).rows?.[0] ?? null, before);

  // the server action: a worker is refused
  const uid = `oc-w-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'w', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const refused = await (opsApi.getOpsCenter as unknown as (o?: unknown) => Promise<R<unknown>>)();
  assert.equal(refused.ok, false);
});

test("items: each open item comes with its kind, owner, age and link, oldest first — and only from this plant", async () => {
  const a = await plant("פריטים");
  const b = await plant("אחר2");
  const sql = await getSql();
  const hrs = (h: number) => ago(h * 60);
  // plant A
  await raw(`insert into tasks (id, plant_id, title, status, assignee_role, due_date, created_at) values ('i-t1', $1, 'לאשר מחיר', 'todo', 'owner', '2026-11-20', $2)`, [a, hrs(72)]);
  await raw(`insert into tasks (id, plant_id, title, status, assignee_role, due_date, created_at) values ('i-t2', $1, 'משימה של תחנה', 'todo', 'center:print', '2026-11-29', $2)`, [a, hrs(10)]);
  await raw(`insert into tasks (id, plant_id, title, status, assignee_role, due_date) values ('i-t3', $1, 'בוצעה', 'done', 'owner', '2026-11-01')`, [a]);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, created_at) values ('i-d1', $1, 'H100', 'לקוח א', 'draft', $2)`, [a, hrs(30)]);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, issued_at, hash_status, created_at) values ('i-d2', $1, 'H101', 'לקוח ב', 'issued', $2, 'failed', $2)`, [a, hrs(5)]);
  await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, idem, status, created_at) values ('i-m1', $1, 'send_text', 'secret-chat', 'i1', 'pending', $2)`, [a, ago(45)]);
  await raw(`insert into print_agents (id, plant_id, name, computer, token_hash, last_seen) values ('i-pa', $1, 'x', 'PC-FLOOR', 'ih-a', $2)`, [a, ago(95)]);
  // plant B: things that must never show in A
  await raw(`insert into tasks (id, plant_id, title, status, assignee_role, due_date) values ('i-tb', $1, 'של אחר', 'todo', 'owner', '2026-11-01')`, [b]);
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, created_at) values ('i-db', $1, 'HB1', 'לקוח אחר', 'draft', $2)`, [b, hrs(99)]);

  const items = await opsItems(sql, a, wed);
  const by = (kind: string) => items.filter((i) => i.kind === kind);
  assert.deepEqual(by("ownerTask").map((i) => [i.label, i.owner, i.area, i.href]), [["לאשר מחיר", "owner", "deploy", "/tasks"]], "a done task and plant B's task are not listed");
  assert.equal(by("ownerTask")[0]!.ageMin, 72 * 60);
  assert.deepEqual(by("overdueTask").map((i) => [i.label, i.owner]), [["לאשר מחיר", "owner"], ["משימה של תחנה", "admin"]], "a station task waits on administration; oldest due first");
  assert.deepEqual(by("noteDraft").map((i) => [i.label, i.href, i.owner]), [["H100 · לקוח א", "/ship/i-d1", "admin"]]);
  assert.deepEqual(by("noteFailed").map((i) => [i.label, i.href]), [["H101 · לקוח ב", "/ship/i-d2"]]);
  assert.deepEqual(by("mealJob").map((i) => [i.label, i.owner, i.ageMin]), [["send_text", "system", 45]], "the chat id is never shown");
  assert.deepEqual(by("agentOffline").map((i) => [i.label, i.owner, i.ageMin]), [["PC-FLOOR", "agent", 95]]);
  assert.ok(!items.some((i) => i.label.includes("אחר") && i.kind !== "overdueTask") && !items.some((i) => i.label.includes("HB1")), "nothing of plant B");
  assert.deepEqual(items.map((i) => i.ageMin), [...items.map((i) => i.ageMin)].sort((x, y) => (y ?? -1) - (x ?? -1)), "oldest first");
  // at night an agent that sleeps is not an open item
  assert.equal((await opsItems(sql, a, night)).filter((i) => i.kind === "agentOffline").length, 0);
  // the centre carries them, and the lists are bounded
  const gh = async () => ({ read: false as const, alertsUrl: "a", todoUrl: "t" });
  assert.equal((await opsCenter(sql, a, wed, gh, async () => ({ count: 0, rows: [] }))).items.length, items.length);
  for (let n = 0; n < 12; n++) await raw(`insert into tasks (id, plant_id, title, status, assignee_role, due_date) values ($1, $2, 't', 'todo', 'owner', '2026-11-01')`, [`i-many${n}`, a]);
  assert.equal((await opsItems(sql, a, wed)).filter((i) => i.kind === "overdueTask").length, 8);
});

test("rules: backup age from the copy's day label (the night's run is labelled with the next morning), red after 26 h only in work hours; low disk and silent workers", () => {
  const dayStart = (ymd: string) => new Date(`${ymd}T00:00:00+02:00`); // winter: Israel = UTC+2
  // Wed 10:00 Israel; label 2026-12-02 = the 23:30 run of Tue → 10.5 h old
  assert.equal(backupAgeMin("2026-12-02", wed, dayStart), 630);
  assert.equal(backupAgeMin("", wed, dayStart), null);
  assert.equal(backupAgeMin("not a day", wed, dayStart), null);
  const hosts = (ageMin: number | null, extra: Record<string, unknown> = {}) => ({ ...none, hosts: { backups: [{ computer: "GOLD-SERVER", ageMin, error: false, lowDisk: false, ...extra }], workers: [] } });
  const tile = (raw: Raw, at = wed) => buildTiles(raw, at).find((t) => t.id === "hosts")!;
  assert.equal(tile(hosts(25 * 60)).level, "ok");
  assert.equal(tile(hosts(26 * 60 + 1)).level, "bad");
  assert.equal(tile(hosts(26 * 60 + 1)).problems[0]!.n, 26);
  assert.equal(tile(hosts(60 * 60), night).level, "ok", "out of work hours it is not red");
  assert.equal(tile(hosts(null)).level, "warn");
  assert.equal(tile(hosts(60, { lowDisk: true, error: true })).problems.map((p) => p.key).join(), "backupError,lowDisk");
  assert.equal(tile(none).level, "off");
  const w = (...ages: (number | null)[]) => ({ ...none, hosts: { backups: [], workers: ages.map((ageMin, i) => ({ id: `w${i}`, ageMin })) } });
  assert.equal(tile(w(5, 5)).level, "ok");
  assert.equal(tile(w(5, 90)).level, "warn", "one worker down: no backup, but meals run");
  assert.equal(tile(w(90, null)).level, "bad", "all down");
  assert.equal(tile(w(90, null), night).level, "ok");
});

test("rules: late deliveries and supplier orders colour the tiles; an approved order not yet due is only an item", () => {
  const prod = { released: 5, openedToday: 0, doneToday: 0, stuck: 0, overdueTasks: 0 };
  const t1 = buildTiles({ ...none, production: { ...prod, late: 3 } }, wed).find((t) => t.id === "production")!;
  assert.equal(t1.level, "warn");
  assert.deepEqual(t1.counts.find((c) => c.key === "lateDeliveries"), { key: "lateDeliveries", n: 3 });
  assert.equal(buildTiles({ ...none, production: { ...prod, late: null } }, wed).find((t) => t.id === "production")!.counts.some((c) => c.key === "lateDeliveries"), false, "not computed: no count shown");
  const pu = { drafts: 0, approvedToday: 0, hashFailed: 0, overdue: 0, notReceived: 2 };
  const t2 = buildTiles({ ...none, purchasing: pu }, wed).find((t) => t.id === "purchasing")!;
  assert.equal(t2.level, "ok");
  assert.equal(t2.problems[0]!.sev, "info");
  assert.equal(buildTiles({ ...none, purchasing: { ...pu, overdue: 1 } }, wed).find((t) => t.id === "purchasing")!.level, "warn");
});

test("data: late deliveries come from the /brief calculation and link to it; supplier orders overdue or not received, plant isolated; backup copies and bot workers on the hosts tile", async () => {
  const a = await plant("ספקים");
  const b = await plant("אחר3");
  const sql = await getSql();
  const gh = async () => ({ read: false as const, alertsUrl: "a", todoUrl: "t" });
  // 1. late deliveries: the board's rows are injected (the calculation itself is /brief's, tested there); a real call on an empty plant gives zero
  const late = async () => ({ count: 5, rows: [{ woNo: "190001", customer: "לקוח מאחר", daysLate: 4 }, { woNo: "190002", customer: "אחר", daysLate: 1 }] });
  const C = await opsCenter(sql, a, wed, gh, late);
  const lateItems = C.items.filter((i) => i.kind === "lateDelivery");
  assert.deepEqual(lateItems.map((i) => [i.label, i.href, i.ageMin, i.owner]), [["190001 · לקוח מאחר", "/brief", 4 * 1440, "production"], ["190002 · אחר", "/brief", 1440, "production"]]);
  assert.deepEqual(C.tiles.find((t) => t.id === "production")!.counts.find((c) => c.key === "lateDeliveries"), { key: "lateDeliveries", n: 5 });
  // the real calculation runs on a fresh plant (it carries the demo orders): the count and the rows come from the same board
  const real = await lateJobs(a);
  assert.ok(real.count >= real.rows.length && real.rows.every((r) => r.woNo && r.daysLate >= 1));
  // a failing calculation leaves the rest of the page standing
  const broken = await opsCenter(sql, a, wed, gh, async () => {
    throw new Error("boom");
  });
  assert.equal(broken.tiles.find((t) => t.id === "production")!.counts.some((c) => c.key === "lateDeliveries"), false);

  // 2. supplier orders (a: overdue, one not yet due but approved 5 days ago, one received, one fresh; b: an overdue one that must not show)
  const po = (id: string, plant: string, no: number, due: string | null, approvedAgoH: number) =>
    raw(`insert into purchase_orders (id, plant_id, number, status, supplier_name, due_date, approved_at, created_at) values ($1, $2, $3, 'approved', $4, $5, $6, $6)`, [id, plant, no, `ספק ${no}`, due, ago(approvedAgoH * 60)]);
  await po("po-over", a, 26200001, "2026-11-25", 24 * 8);
  await po("po-wait", a, 26200002, "2026-12-20", 24 * 5);
  await po("po-recv", a, 26200003, "2026-11-20", 24 * 9);
  await po("po-new", a, 26200004, "2026-12-30", 3);
  await po("po-b", b, 26200005, "2026-11-01", 24 * 20);
  await raw(`insert into purchase_receipts (id, plant_id, number, status, po_number) values ('rc-1', $1, 1, 'approved', 26200003)`, [a]);
  const items = (await opsCenter(sql, a, wed, gh, async () => ({ count: 0, rows: [] }))).items;
  const pos = items.filter((i) => i.kind === "poOverdue" || i.kind === "poNotReceived");
  assert.deepEqual(pos.map((i) => [i.kind, i.href, i.owner]).sort(), [["poNotReceived", "/purchasing/po-wait", "admin"], ["poOverdue", "/purchasing/po-over", "admin"]].sort());
  assert.ok(!pos.some((i) => i.label.includes("26200003") || i.label.includes("26200005") || i.label.includes("26200004")), "received, other plant and fresh are not listed");
  const tile = (await opsCenter(sql, a, wed, gh, async () => ({ count: 0, rows: [] }))).tiles.find((t) => t.id === "purchasing")!;
  assert.deepEqual(tile.counts.filter((c) => c.key === "poOverdue" || c.key === "poNotReceived").map((c) => [c.key, c.n]), [["poOverdue", 1], ["poNotReceived", 1]]);

  // 3. hosts: backup copy (label = next morning of the 23:30 run) and the bot workers (meals module on)
  await raw(`insert into print_agents (id, plant_id, name, computer, token_hash, last_seen) values ('h-pa', $1, 'x', 'GOLD-SERVER', 'hh-a', $2)`, [a, ago(1)]);
  await raw(`insert into backup_copies (agent_id, plant_id, computer, reported_at, latest_day, free_bytes, error) values ('h-pa', $1, 'GOLD-SERVER', $2, '2026-11-30', 2000000000, '')`, [a, ago(5)]);
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true)`, [a]);
  await raw(`insert into meal_relay_workers (worker_id, role, seen_at, ok_at) values ('bot-box', 'primary', $1, $2), ('gold-server', 'standby', $1, $3)`, [ago(1), ago(2), ago(300)]);
  const H = await opsCenter(sql, a, wed, gh, async () => ({ count: 0, rows: [] }));
  const hosts = H.tiles.find((t) => t.id === "hosts")!;
  assert.equal(hosts.level, "bad");
  assert.deepEqual(hosts.problems.map((p) => p.key), ["backupOld", "lowDisk", "workerDown"]);
  assert.equal(hosts.problems[0]!.n, 58, "label 30.11 = the 23:30 run of 29.11, 58.5 h before Wed 2.12 10:00");
  assert.deepEqual(H.items.filter((i) => i.area === "hosts").map((i) => [i.kind, i.label, i.owner]).sort(), [["backupOld", "GOLD-SERVER", "agent"], ["workerDown", "gold-server", "agent"]].sort());
  // another plant sees none of it
  assert.equal((await opsCenter(sql, b, wed, gh, async () => ({ count: 0, rows: [] }))).tiles.find((t) => t.id === "hosts")!.level, "off");
});

test("rules: plant agent versions on the hosts tile — behind the site is red, unknown over a day is red, a fresh unknown is not", () => {
  const v = (o: Record<string, unknown>) => ({ kind: "print" as const, computer: "PC", version: "1.6.1", latest: "1.6.1", seenAt: ago(1), ...o });
  const hosts = (versions: ReturnType<typeof v>[]): Raw => ({ ...none, hosts: { backups: [], workers: [], versions } });
  const tile = (raw: Raw) => buildTiles(raw, wed).find((t) => t.id === "hosts")!;
  assert.equal(tile(hosts([v({})])).level, "ok");
  assert.equal(tile(hosts([v({ version: "" })])).level, "ok", "unknown for an hour: shown in the table, not red");
  const behind = tile(hosts([v({ version: "1.5.0" }), v({ computer: "B", version: "1.0.0" })]));
  assert.equal(behind.level, "bad");
  assert.deepEqual(behind.problems.map((p) => [p.key, p.n]), [["agentBehind", 2]]);
  const unknown = tile(hosts([v({ version: "", seenAt: ago(25 * 60) })]));
  assert.deepEqual(unknown.problems.map((p) => [p.key, p.n]), [["agentVersionUnknown", 1]]);
  assert.ok(needsHuman(buildTiles(hosts([v({ version: "1.0.0" })]), wed)).some((n) => n.problem.key === "agentBehind"));
});

test("data: agent versions are read from what the agents already send (print agent, connector, bot host), plant isolated, red when behind", async () => {
  const a = await plant("גרסאות");
  const b = await plant("גרסאות אחר");
  const sql = await getSql();
  const gh = async () => ({ read: false as const, alertsUrl: "a", todoUrl: "t" });
  const noLate = async () => ({ count: 0, rows: [] });
  await raw(`insert into print_agents (id, plant_id, name, computer, token_hash, version, last_seen) values ('v-old', $1, 'x', 'OFFICE-PC', 'vv-1', '1.0.0', $2), ('v-ok', $1, 'y', 'GOLD-SERVER', 'vv-2', $3, $2), ('v-b', $4, 'z', 'OTHER', 'vv-3', '0.1.0', $2)`, [a, ago(1), AGENT_VERSION, b]);
  await raw(`insert into print_agents (id, plant_id, name, computer, token_hash, version, last_seen, partner_id) values ('v-conn', $1, 'c', 'SUPPLIER', 'vv-4', $2, $3, 'p1')`, [a, CONNECTOR_VERSION, ago(1)]);
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true)`, [a]);
  await raw(`delete from meal_relay_workers`); // the table has no plant_id (bot hosts are plant-wide): start clean
  await raw(`insert into meal_relay_workers (worker_id, role, seen_at, ok_at, version, computer) values ('host-1', 'primary', $1, $1, '0.9.0', 'GOLD-SERVER'), ('host-2', 'standby', $1, $1, '', '')`, [ago(1)]);
  const C = await opsCenter(sql, a, wed, gh, noLate);
  assert.deepEqual(C.versions.map((x) => [x.kind, x.computer, x.state]), [["print", "OFFICE-PC", "behind"], ["goldHost", "GOLD-SERVER", "behind"], ["goldHost", "host-2", "unknown"], ["print", "GOLD-SERVER", "current"], ["connector", "SUPPLIER", "current"]]);
  assert.equal(C.versions.find((x) => x.computer === "OFFICE-PC")!.latest, AGENT_VERSION);
  assert.equal(C.versions.find((x) => x.kind === "goldHost")!.latest, GOLD_HOST_VERSION);
  const hosts = C.tiles.find((t) => t.id === "hosts")!;
  assert.equal(hosts.level, "bad");
  assert.deepEqual(hosts.problems.filter((p) => p.key.startsWith("agent")).map((p) => [p.key, p.n]), [["agentBehind", 2]]);
  const other = await opsCenter(sql, b, wed, gh, noLate);
  assert.deepEqual(other.versions.map((x) => x.computer), ["OTHER"], "only its own computers");
});

test("items: a draft job waiting for release over a day, and an open delivery note that goes over its order (notify sources)", async () => {
  const a = await plant("שחרור והפרש");
  const b = await plant("אחר3");
  const sql = await getSql();
  const hrs = (h: number) => ago(h * 60);
  const order = async (plantId: string, id: string, qty: number, extra = "") => {
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values ($1, $2, $1, $1, 'לקוח ד', 'X1', 'פריט', $3, $3, $3, '2026-12-20', 't')`,
      [id, plantId, qty],
    );
    if (extra) await raw(extra, [id]);
  };
  const wo = async (plantId: string, id: string, orderId: string, status: string, age: number, steps = 1) => {
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, created_at) values ($1, $2, $1, $3, 100, 100, $4, 't', $5)`, [id, plantId, orderId, status, hrs(age)]);
    for (let i = 1; i <= steps; i++) await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, $3, 'print', 'pending')`, [`${id}-s${i}`, id, i]);
  };
  await order(a, "rl-o1", 1000);
  await order(a, "rl-o2", 1000);
  await order(a, "rl-o3", 1000);
  await order(a, "rl-o4", 1000, `update orders set archived_at = now() where id = $1`);
  await wo(a, "R-OLD", "rl-o1", "draft", 30);
  await wo(a, "R-NEW", "rl-o2", "draft", 3);
  await wo(a, "R-NOSTEPS", "rl-o3", "draft", 30, 0);
  await wo(a, "R-ARCH", "rl-o4", "draft", 30);
  await wo(a, "R-OUT", "rl-o1", "released", 30);
  await order(b, "rl-ob", 1000);
  await wo(b, "R-OTHER", "rl-ob", "draft", 30);
  // delivery notes: one line 1200 of 1000 ordered (over the 10%), one 1050 (within), a shipped note and a cancelled one never count
  await order(a, "dn-o1", 1000);
  await order(a, "dn-o2", 1000);
  await order(a, "dn-o3", 1000);
  const note = async (id: string, plantId: string, orderId: string, qty: number, status: string, age = 5) => {
    await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, created_at) values ($1, $2, $1, 'לקוח ד', $3, $4)`, [id, plantId, status, hrs(age)]);
    await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ($1, $2, $3, 'X1', 'פריט', $4)`, [`${id}-l`, id, orderId, qty]);
  };
  await note("N-OVER", a, "dn-o1", 1200, "issued");
  await note("N-WITHIN", a, "dn-o2", 1050, "draft");
  await note("N-SHIPPED", a, "dn-o3", 1500, "shipped");
  await note("N-OLDER-CANCELLED", a, "dn-o1", 900, "cancelled");
  const items = await opsItems(sql, a, wed);
  const by = (kind: string) => items.filter((i) => i.kind === kind);
  assert.deepEqual(by("jobRelease").map((i) => [i.label, i.owner, i.area, i.href]), [["R-OLD · לקוח ד", "production", "production", "/release?wo=R-OLD"]], "over a day, with a route, not archived, only this plant, only drafts");
  assert.equal(by("jobRelease")[0]!.ageMin, 30 * 60);
  assert.deepEqual(by("noteDiff").map((i) => [i.label, i.owner, i.area, i.href]), [["N-OVER · לקוח ד", "admin", "shipping", "/ship/N-OVER"]], "over the order beyond 10% on an open note; within it, shipped and cancelled are not listed");
  // the kinds are notify's approval sources
  const { APPROVAL_KINDS } = await import("@/modules/notify/rules/notify");
  assert.ok(APPROVAL_KINDS.includes("jobRelease" as never) && APPROVAL_KINDS.includes("noteDiff" as never));
});
