// Dies PR A1 (23.11.2026): הרשאת ליבה dies.read — קריאה בלבד במחסן המבלטים, בלי מודול, בלי שינוי תפקיד, בלי כתיבה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import { fillDieTraits } from "@/lib/mes/api/die-audit";
import { canOpen } from "@/lib/mes/rules/roles";
import { canReadDies, canWriteDies } from "@/lib/mes/rules/die-access";
import { allGrants, CORE_GRANTS, grantOfPath, hasGrant } from "@/modules/registry";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const denied = (r: R<unknown>) => {
  assert.equal(r.ok, false, "expected a denial");
  assert.match((r as { error: string }).error, /לא בתפקיד שלך/);
};

const admin = { role: "manager" as const, roles: ["admin" as const] };

test("rules: dies.read is a core grant (valid with no module on), reads follow role OR grant, writes follow role only; /dies is not opened to admin by role", () => {
  assert.ok(CORE_GRANTS.some((g) => g.id === "dies.read" && g.screens.includes("/dies")));
  assert.ok(allGrants().some((g) => g.id === "dies.read" && g.module === null));
  assert.equal(grantOfPath("/dies")?.grant.id, "dies.read");
  assert.equal(hasGrant({ grants: ["dies.read"] }, "dies.read"), true, "no module needed");
  assert.equal(hasGrant({ modules: ["purchasing"] }, "dies.read"), false);
  // reads
  assert.equal(canReadDies(admin), false, "admin by role: no");
  assert.equal(canReadDies({ ...admin, grants: ["dies.read"] }), true);
  for (const r of ["production", "prepress", "owner"] as const) assert.equal(canReadDies({ role: "manager", roles: [r] }), true, r);
  assert.equal(canReadDies({ role: "manager", roles: ["sales"] }), false);
  // writes: the grant never gives them
  assert.equal(canWriteDies({ ...admin, grants: ["dies.read"] }), false);
  for (const r of ["production", "prepress", "owner"] as const) assert.equal(canWriteDies({ role: "manager", roles: [r] }), true, r);
  // the screen
  assert.equal(canOpen(admin, "/dies"), false);
  assert.equal(canOpen({ ...admin, grants: ["dies.read"] }, "/dies"), true);
  assert.equal(canOpen({ ...admin, grants: ["dies.read"] }, "/dies?tab=wait"), true);
  assert.equal(canOpen({ ...admin, grants: ["dies.read"] }, "/gantt"), false, "the grant opens nothing else");
  assert.equal(canOpen({ role: "manager", roles: ["production"] }, "/dies"), true);
  assert.equal(canOpen({ role: "manager", roles: ["sales"] }, "/dies"), false);
  assert.equal(canOpen({ role: "manager", roles: ["admin"], trial: {} , grants: ["dies.read"] }, "/dies"), false, "trial plants open nothing");
});

async function setup() {
  const owner = `dg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל הרשאת מבלטים" }));
  const person = async (name: string, roles: string) => {
    const uid = `dg-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [uid, p.plantId, name, roles]);
    return uid;
  };
  const botUser = await person("GROK BOT ORDERS", "admin");
  const otherAdmin = await person("מנהל אדמיניסטרציה אחר", "admin");
  const production = await person("מנהל ייצור", "production");
  must(await api.addDie({ dot: "DOT167333", location: "מדף 4", strip: "", stripLocation: "", arrivedOn: "", knife: "", note: "" }));
  const dieId = must(await api.listDies({ q: "167333" })).rows[0]!.id;
  return { owner, botUser, otherAdmin, production, dieId, plantId: p.plantId };
}

const readAll = async (dieId: string) => ({
  list: await api.listDies({ q: "" }),
  detail: await api.dieDetail(dieId),
  waiting: await api.waitingForDie(),
  ordered: await api.orderedDies(),
  scrap: await api.scrapList(18),
});
const writeAll = async (dieId: string) => [
  await api.saveDie({ id: dieId, status: "stock", location: "x", strip: "", arrivedOn: "", note: "" }),
  await api.addDie({ dot: "DOT999001", location: "", strip: "", stripLocation: "", arrivedOn: "", knife: "", note: "" }),
  await api.scrapDies({ ids: [dieId], note: "" }),
  await api.planDieScrap({ ids: [dieId], on: true }),
  await api.restoreDie({ id: dieId, note: "" }),
  await api.renewKnives(dieId),
  await api.setDieSheetLimit(1500),
  await api.dismissDie(dieId),
  // closed in the review of the first version: these used to need only "any manager"
  await api.linkDie({ woId: "x", dot: "DOT167333" }),
  await api.orderDie({ woId: "x", dot: "DOT777777", note: "" }),
  await api.applyDieLocations({ file: "" }),
  await api.answerDieLocation({ id: dieId, kind: "die", place: "מדף 9" }),
  await fillDieTraits({ woIds: [] }),
];

test("an admin without the grant is denied every die read and write; with the grant the five reads work and every write is still denied; another admin and the bot's role are unchanged; revoking restores the denial", async () => {
  const f = await setup();
  // 1. no grant
  asUser(f.botUser);
  const none = await readAll(f.dieId);
  for (const r of Object.values(none)) denied(r as R<unknown>);
  for (const r of await writeAll(f.dieId)) denied(r as R<unknown>);
  // 2. the owner ticks the grant: a core grant, no module needed
  asUser(f.owner);
  assert.equal(must(await mods.setMemberGrant({ userId: f.botUser, grantId: "dies.read", on: true })).ok, true);
  assert.deepEqual(((await raw(`select grant_id from member_grants where plant_id = $1 and user_id = $2`, [f.plantId, f.botUser])) as { grant_id: string }[]).map((r) => r.grant_id), ["dies.read"]);
  asUser(f.botUser);
  const some = await readAll(f.dieId);
  assert.equal(must(some.list as R<{ rows: unknown[] }>).rows.length >= 1, true, "sees the warehouse");
  assert.equal(must(some.detail as R<{ dot: string }>).dot, "DOT167333");
  must(some.waiting as R<unknown>);
  must(some.ordered as R<unknown>);
  must(some.scrap as R<unknown>);
  for (const r of await writeAll(f.dieId)) denied(r as R<unknown>);
  // the job-card writes that were never role-gated are not part of this grant (unchanged), and the role is still admin only
  const roles = ((await raw(`select roles from members where user_id = $1`, [f.botUser])) as { roles: string }[])[0]!.roles;
  assert.equal(roles, "admin");
  // 3. another admin is not affected
  asUser(f.otherAdmin);
  for (const r of Object.values(await readAll(f.dieId))) denied(r as R<unknown>);
  // 4. production still reads and writes
  asUser(f.production);
  must(await api.listDies({ q: "" }));
  must(await api.saveDie({ id: f.dieId, status: "stock", location: "מדף 5", strip: "", arrivedOn: "", note: "" }));
  // 5. revoke
  asUser(f.owner);
  must(await mods.setMemberGrant({ userId: f.botUser, grantId: "dies.read", on: false }));
  asUser(f.botUser);
  for (const r of Object.values(await readAll(f.dieId))) denied(r as R<unknown>);
});

test("the grant can only be given by the owner or the office, only to a person of the plant, and is never given automatically (no admin gets it by role, nothing is seeded)", async () => {
  const f = await setup();
  asUser(f.production);
  const byProduction = await mods.setMemberGrant({ userId: f.botUser, grantId: "dies.read", on: true });
  assert.equal(byProduction.ok, false, "production is not the office");
  asUser(f.owner);
  assert.equal((await mods.setMemberGrant({ userId: "nobody", grantId: "dies.read", on: true })).ok, false);
  assert.equal(Number(((await raw(`select count(*)::int as n from member_grants where grant_id = 'dies.read'`)) as { n: number }[])[0]!.n), 0, "nobody has it until the owner ticks it");
});
