// LOGIX — אישור QA (בעלים 22.11): מי מאשר, לכל משטח כברירת מחדל, הגדרה לפקע
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { getSql } from "@/lib/db";
import { qaStates } from "@/lib/mes/logix-qa.server";
import { readFileSync } from "node:fs";
import { canApproveQa, qaGroups, qaOf } from "@/lib/mes/rules/pallet-qa";
import { palletState } from "@/lib/mes/rules/pallet-state";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup() {
  const uid = `qa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל QA" }));
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
  const jobNo = String(870000 + Math.floor(Math.random() * 60000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח QA", itemCode: `QA-${jobNo}`, description: "קופסה", qty: 200, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 200, gross: 200 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  const pallets = ((await raw(`select id from work_orders where order_id = $1 and id <> $2 and qty > 0 order by wo_no`, [orderId, woId])) as any[]).map((r) => r.id as string);
  return { uid, plantId, orderId, pallets, jobNo };
}

async function member(plantId: string, role: "manager" | "operator", roles: string | null) {
  const id = `qa-m-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'חבר', $2, true)`, [id, `${id}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'חבר', $3, $4)`, [id, plantId, role, roles ?? ""]);
  return id;
}

test("who approves QA: owner, warehouse worker, production, admin — not sales, print, another worker or a supplier", () => {
  const ship = [{ centerId: "ship" }];
  assert.ok(canApproveQa({ role: "manager", roles: ["owner"] }, []));
  assert.ok(canApproveQa({ role: "manager", roles: ["production"] }, []));
  assert.ok(canApproveQa({ role: "manager", roles: ["admin"] }, []));
  assert.ok(canApproveQa({ role: "operator" }, ship));
  assert.ok(!canApproveQa({ role: "manager", roles: ["sales"] }, []));
  assert.ok(!canApproveQa({ role: "manager", roles: ["print"] }, ship));
  assert.ok(!canApproveQa({ role: "operator" }, [{ centerId: "pack" }]));
  assert.ok(!canApproveQa({ role: "operator", partnerId: "p1" }, ship));
  assert.equal(qaOf(null, false, false), "none");
  assert.equal(qaOf("pallet", true, false), "ok");
  assert.equal(qaOf("job", true, false), "pending");
  assert.equal(palletState({ stage: "ship", qa: "pending", claim: null, note: null, loaded: false, driverHasPlan: false, departed: false, returned: false, today: "2026-11-22" }).state, "qa");
});

test("no QA setting = none (as before); per pallet approves one pallet; per job approves all its pallets", async () => {
  const { uid, plantId, pallets } = await setup();
  assert.equal(pallets.length, 2);
  const sql = await getSql();
  assert.deepEqual([...(await qaStates(sql, plantId, pallets)).values()], ["none", "none"]);
  assert.equal((await api.approvePalletQa({ woId: pallets[0] } as never)).ok, false, "no QA in the plant: nothing to approve");

  must(await api.setQaScope({ scope: "pallet" } as never));
  assert.deepEqual([...(await qaStates(sql, plantId, pallets)).values()], ["pending", "pending"]);

  // a sales manager can't approve; the warehouse worker can
  const sales = await member(plantId, "manager", "sales");
  asUser(sales);
  assert.equal((await api.approvePalletQa({ woId: pallets[0] } as never)).ok, false);
  assert.equal((await api.setQaScope({ scope: "job" } as never)).ok, false, "only the owner sets the scope");
  const worker = await member(plantId, "operator", null);
  const ship = ((await raw(`select id from machines where plant_id = $1 and center_id = 'ship' limit 1`, [plantId]))[0] as any)?.id as string | undefined;
  if (ship) {
    await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [worker, ship]);
    asUser(worker);
    assert.equal(must(await api.approvePalletQa({ woId: pallets[0] } as never)).scope, "pallet");
  } else {
    asUser(await member(plantId, "manager", "production"));
    must(await api.approvePalletQa({ woId: pallets[0] } as never));
  }
  assert.deepEqual([...(await qaStates(sql, plantId, pallets)).values()], ["ok", "pending"], "per pallet: only that pallet");

  asUser(uid);
  must(await api.setQaScope({ scope: "job" } as never));
  assert.deepEqual([...(await qaStates(sql, plantId, pallets)).values()], ["pending", "pending"], "per job needs its own approval");
  asUser(await member(plantId, "manager", "admin"));
  assert.equal(must(await api.approvePalletQa({ woId: pallets[1] } as never)).scope, "job");
  assert.deepEqual([...(await qaStates(sql, plantId, pallets)).values()], ["ok", "ok"], "one approval covers the job");
  asUser(uid);
});

// ── המסך (LOGIX-3): palletQaView, QaPanel, QaScopeCard ──

test("screen rule: nothing without a setting; a row per pallet or one row per job, pending first", () => {
  const p = (woId: string, orderId: string, at = "") => ({ woId, woNo: woId.toUpperCase(), orderId, jobNo: `J-${orderId}`, customer: "c", qty: 100, by: at ? "דנה" : "", at });
  const list = [p("a1", "o1", "2026-11-26 08:00:00+00"), p("b1", "o2"), p("b2", "o2")];
  assert.deepEqual(qaGroups(null, list), [], "no QA in the plant: no rows at all");
  const perPallet = qaGroups("pallet", list);
  assert.deepEqual(perPallet.map((g) => [g.woId, g.state]), [["b1", "pending"], ["b2", "pending"], ["a1", "ok"]]);
  assert.equal(perPallet[2]!.by, "דנה");
  const perJob = qaGroups("job", list);
  assert.equal(perJob.length, 2, "one row per order");
  assert.deepEqual(perJob[0], { key: "o2", woId: "b1", jobNo: "J-o2", customer: "c", palletNos: ["B1", "B2"], qty: 200, state: "pending", by: "", at: "" });
});

test("QA screen: empty while logix_qa is null; pending rows, who approved and when; who sees the approve action", async () => {
  const { uid, plantId, orderId, pallets, jobNo } = await setup();
  const sql = await getSql();
  // the pallets wait at ship (createPallet at the last production step puts them there)
  const atShip = ((await raw(`select count(*)::int as n from route_steps where work_order_id = any($1::text[]) and center_id = 'ship' and status = 'active'`, [pallets]))[0] as any).n;
  assert.equal(atShip, 2, "both pallets wait at ship");

  // null = today's behaviour: the view is empty, nothing is written, nothing to approve
  assert.deepEqual(must(await api.palletQaView()), { scope: null, owner: true, canApprove: false, groups: [] });
  assert.equal(((await raw(`select logix_qa from truck_settings where plant_id = $1`, [plantId]))[0] as any)?.logix_qa ?? null, null);
  assert.equal(((await raw(`select count(*)::int as n from logix_qa_approvals where plant_id = $1`, [plantId]))[0] as any).n, 0);
  assert.deepEqual([...(await qaStates(sql, plantId, pallets)).values()], ["none", "none"]);

  must(await api.setQaScope({ scope: "pallet" } as never));
  // the plant's seed has its own pallets at ship: the test looks at its own
  const mine = async () => {
    const v = must(await api.palletQaView());
    return { ...v, groups: v.groups.filter((g) => g.jobNo === jobNo) };
  };
  let view = await mine();
  assert.equal(view.scope, "pallet");
  assert.ok(view.owner && view.canApprove);
  assert.deepEqual(view.groups.map((g) => [g.woId, g.state, g.by]).sort(), pallets.map((w) => [w, "pending", ""]).sort());

  // sales: sees the state, no approve action, and the server refuses. A worker of another station sees nothing
  asUser(await member(plantId, "manager", "sales"));
  view = await mine();
  assert.ok(!view.owner && !view.canApprove);
  assert.equal(view.groups.length, 2);
  assert.equal((await api.approvePalletQa({ woId: pallets[0] } as never)).ok, false);
  const other = await member(plantId, "operator", null);
  asUser(other);
  view = await mine();
  assert.ok(!view.canApprove);
  assert.deepEqual(view.groups, [], "no machine at ship: no warehouse list");
  // a supplier's user never reaches it
  const partner = await member(plantId, "operator", null);
  await raw(`update members set partner_id = 'p-qa' where user_id = $1`, [partner]);
  asUser(partner);
  assert.equal((await api.palletQaView()).ok, false, "a supplier does not see QA");
  assert.equal((await api.approvePalletQa({ woId: pallets[0] } as never)).ok, false, "a supplier does not approve");

  // production manager approves one pallet: the row shows who and when
  const prod = await member(plantId, "manager", "production");
  asUser(prod);
  assert.ok(must(await api.palletQaView()).canApprove);
  must(await api.approvePalletQa({ woId: pallets[0] } as never));
  view = await mine();
  const done = view.groups.find((g) => g.woId === pallets[0])!;
  assert.equal(done.state, "ok");
  assert.equal(done.by, "חבר");
  assert.match(done.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, "approval time, ISO");
  assert.ok(Math.abs(Date.now() - new Date(done.at).getTime()) < 120_000);
  assert.equal(view.groups.find((g) => g.woId === pallets[1])!.state, "pending");
  assert.equal(view.groups[0]!.woId, pallets[1], "pending first");

  // per job: one row for the order, one approval covers it
  asUser(uid);
  must(await api.setQaScope({ scope: "job" } as never));
  view = await mine();
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0]!.key, orderId);
  assert.equal(view.groups[0]!.palletNos.length, 2);
  assert.equal(view.groups[0]!.state, "pending");
  must(await api.approvePalletQa({ woId: view.groups[0]!.woId } as never));
  view = await mine();
  assert.equal(view.groups[0]!.state, "ok");
  assert.equal(view.groups[0]!.by, "בעלים");

  // back to no QA: the screen is empty again; QA never moved a pallet or a step
  must(await api.setQaScope({ scope: null } as never));
  assert.deepEqual(must(await api.palletQaView()), { scope: null, owner: true, canApprove: false, groups: [] });
  assert.equal(((await raw(`select count(*)::int as n from route_steps where work_order_id = any($1::text[]) and center_id = 'ship' and status = 'active'`, [pallets]))[0] as any).n, 2);
});

test("QA screen wiring: hidden without a setting, on the reservation tab, the ship queue and the owner's truck settings, in four languages", async () => {
  const panel = readFileSync("src/components/dispatch/qa-panel.tsx", "utf8");
  assert.match(panel, /if \(!enabled \|\| !view\?\.scope\) return null;/, "no QA in the plant: the panel renders nothing");
  assert.match(panel, /if \(!enabled\) return;\s*const r = await palletQaView\(\)/, "LOGIX-4: no call to palletQaView unless the plant has QA");
  assert.match(panel, /if \(!view\?\.owner\) return null;/, "the scope setting is the owner's");
  assert.match(panel, /view\.canApprove \? \(\s*<BarButton/, "the approve action only for who may approve");
  assert.doesNotMatch(panel, /import [^;]*\.server"/, "no server module in a client file");
  assert.match(readFileSync("src/components/dispatch/reserve-panel.tsx", "utf8"), /<QaPanel enabled=\{Boolean\(report\?\.qa\)\} \/>/, "the reservation tab passes the flag its own report carries");
  assert.match(readFileSync("src/routes/_app/queue.$centerId.tsx", "utf8"), /centerId === "ship" && qaOn \? <QaPanel enabled \/> : null/, "only in the waiting-to-ship queue, and only when the queue's own answer says QA is on");
  assert.match(readFileSync("src/routes/_app/queue.$centerId.tsx", "utf8"), /setQaOn\(Boolean\(res\.qa\)\)/);
  assert.match(readFileSync("src/components/trucks-panel.tsx", "utf8"), /<QaScopeCard \/>/);
  // every text through t(), and the worker screen in he / en / th / hi (not an English copy)
  const used = [...new Set([...panel.matchAll(/"(lx\.qa\.[a-zA-Z.]+)"/g)].map((m) => m[1]!))];
  assert.ok(used.length >= 15);
  assert.doesNotMatch(panel.replace(/\/\*[\s\S]*?\*\/|\/\/.*|\{\/\*[\s\S]*?\*\/\}/g, ""), /[\u0590-\u05ff]/, "no Hebrew text outside t()");
  const { makeT } = await import("@/lib/i18n/t");
  const { loadBook } = await import("@/lib/i18n/t");
  for (const lang of ["en", "th", "hi"] as const) await loadBook(lang);
  const en = makeT("en").t;
  for (const lang of ["he", "th", "hi"] as const) {
    const t = makeT(lang).t;
    for (const key of used) {
      const text = t(key as never);
      assert.ok(text && text !== key, `${lang} ${key}`);
      if (key !== "lx.qa.by") assert.notEqual(text, en(key as never), `${lang} ${key} is its own text`);
    }
  }
});

test("LOGIX-4: the calls the two screens already make carry 'the plant has QA' — off with logix_qa null, on when set; no flag outside the ship queue", async () => {
  const { reserveReport } = await import("@/lib/mes/pallet-reserve-report.server");
  const { plantId } = await setup();
  const sql = await getSql();
  const shipQueue = async () => (await api.listQueue("ship" as never)) as { ok: boolean; qa?: boolean };
  assert.equal(((await raw(`select logix_qa from truck_settings where plant_id = $1`, [plantId]))[0] as any)?.logix_qa ?? null, null);
  assert.equal((await shipQueue()).qa, false, "ship queue, no QA: the flag is off");
  assert.equal((await reserveReport(sql, plantId)).qa, false, "reservation report, no QA: the flag is off");
  must(await api.setQaScope({ scope: "pallet" } as never));
  assert.equal((await shipQueue()).qa, true, "ship queue, QA set: on");
  assert.equal((await reserveReport(sql, plantId)).qa, true, "reservation report, QA set: on");
  assert.equal(((await api.listQueue("pack" as never)) as { qa?: boolean }).qa, undefined, "other stations carry no flag");
  must(await api.setQaScope({ scope: null } as never));
  assert.equal((await shipQueue()).qa, false, "switched off again");
});
