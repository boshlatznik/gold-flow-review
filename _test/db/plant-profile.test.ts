/**
 * The plant's identity on documents (migration 0351, plant_profile; CTO 9.12.2026 — self-setup SaaS, gap "every document prints the
 * reference plant's identity").
 * • The reference plant's documents are byte for byte what main printed: the golden files in _test/golden/plant-profile were rendered by
 *   plant-profile.golden.ts on main's code (constants in the components), and here the same inputs render with the row migration 0351
 *   writes for the reference plant.
 * • A new plant (no row) prints none of the reference plant's details, on any document.
 * • The migration's guards raise instead of overwriting a plant's own profile.
 * • Bootstrap brings the profile to the screen; public notes carry it; mail recipients come from the plant.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadDocProfile, plantRecipients } from "@/lib/mes/plant-profile.server";
import { emptyDocProfile, type PlantDocProfile } from "@/lib/mes/rules/plant-profile";
import { GOLDEN_DIR } from "./plant-profile-fixtures.ts";
import { renderDocs, viteLoader, type Loader } from "./plant-profile-render.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

/** the reference plant's details that must never print for another plant */
const FOREIGN = /gold-letter|51-900003-8|519000038|goldletter-logo|letter-mark|letter-banner|signature(-en)?\.png|נתניה|Netanya|8822250|8846941|אות הזהב|Gold ?Letter|דגניה|Degan/i;

const MIGRATION = readFileSync("migrations/0351_plant_profile.sql", "utf8");
const REFERENCE_BLOCK = MIGRATION.slice(MIGRATION.indexOf("do $$"), MIGRATION.indexOf("-- END REFERENCE PLANT DATA"));

let load: Loader;
let Provider: (props: { value: PlantDocProfile; children: ReactElement }) => ReactElement;
before(async () => {
  load = await viteLoader();
  Provider = (await load.ssrLoadModule("/src/lib/mes/plant-profile-context.tsx")).PlantProfileProvider as typeof Provider;
});
after(async () => {
  await load?.close();
});
const withProfile = (value: PlantDocProfile) => (el: ReactElement) => createElement(Provider as never, { value } as never, el);

async function plant(name: string) {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  const profile = must(await api.bootstrap({ plantName: name } as never));
  return { uid, plantId: profile.plantId };
}

let reference = "";
test("the reference plant: migration 0351 writes today's constants, and every document renders byte for byte as on main", async () => {
  // the first regular plant of the database is the home plant (api/core.ts homePlantId), as אות הזהב is on production
  reference = (await plant("אות הזהב")).plantId;
  await raw(REFERENCE_BLOCK);
  const sql = await getSql();
  const profile = await loadDocProfile(sql, reference);
  assert.equal(profile.taxId, "51-900003-8");
  assert.equal(profile.nameHe, "אות הזהב תעשיית אריזות ודפוס בע״מ");
  const out = await renderDocs(load, withProfile(profile));
  assert.equal(Object.keys(out).length, 11);
  for (const [name, html] of Object.entries(out)) {
    const golden = readFileSync(`${GOLDEN_DIR}/${name}.html`, "utf8");
    assert.equal(html + "\n", golden, `${name}: the reference plant's document changed`);
  }
  // running the block again changes nothing (the row is there, equal)
  await raw(REFERENCE_BLOCK);
  assert.deepEqual(await loadDocProfile(sql, reference), profile);
});

test("a new plant prints none of the reference plant's details on any document; empty fields stay empty", async () => {
  const { plantId } = await plant("מפעל חדש");
  const sql = await getSql();
  const profile = await loadDocProfile(sql, plantId);
  assert.deepEqual(profile, emptyDocProfile(), "no row = an empty profile");
  for (const value of [profile, emptyDocProfile()]) {
    const out = await renderDocs(load, withProfile(value));
    for (const [name, html] of Object.entries(out)) assert.doesNotMatch(html, FOREIGN, `${name} printed the reference plant's details`);
  }
  // with no provider at all (a document rendered outside the app) — blank too
  const bare = await renderDocs(load);
  for (const [name, html] of Object.entries(bare)) assert.doesNotMatch(html, FOREIGN, `${name} (no provider)`);
});

test("a plant's own profile prints on its documents", async () => {
  const { plantId } = await plant("דפוס הצפון");
  await raw(
    `insert into plant_profile (plant_id, name_he, name_en, tax_id, address_he, address_en, phone, email, website, logo_url, mark_url)
     values ($1, 'דפוס הצפון בע״מ', 'North Print Ltd', '51-000000-1', 'הנמל 5, חיפה', '5 Port St, Haifa', '04-1234567', 'office@north.test', 'www.north.test', '/brand/north.png', '/brand/north-mark.png')`,
    [plantId],
  );
  const profile = await loadDocProfile(await getSql(), plantId);
  const out = await renderDocs(load, withProfile(profile));
  assert.match(out["delivery-he"]!, /דפוס הצפון בע״מ/);
  assert.match(out["delivery-he"]!, /51-000000-1/);
  assert.match(out["delivery-he"]!, /הנמל 5, חיפה/);
  assert.match(out["delivery-en"]!, /North Print Ltd/);
  assert.match(out["delivery-en"]!, /B\.N\. 51-000000-1/);
  assert.match(out["delivery-en"]!, /E-mail: office@north\.test {2}\* {2}http:\/\/www\.north\.test {2}\* {2}Tel: 04-1234567/);
  assert.match(out["sign-he"]!, /src="\/brand\/north\.png"/);
  assert.match(out["quote"]!, /הנמל 5, חיפה, טל\. 04-1234567/);
  assert.match(out["coc"]!, /הנמל 5, חיפה · <span class="ltr">North Print Ltd<\/span>/);
  assert.match(out["tech"]!, /src="\/brand\/north\.png"/);
  for (const [name, html] of Object.entries(out)) assert.doesNotMatch(html, FOREIGN, name);
});

test("the migration's guards: another plant's own profile is never overwritten; a reference plant that isn't the home plant stops it", async () => {
  await raw(`update plant_profile set name_he = 'שם אחר' where plant_id = $1`, [reference]);
  await assert.rejects(raw(REFERENCE_BLOCK), /already has its own profile/);
  await raw(`update plant_profile set name_he = 'אות הזהב תעשיית אריזות ודפוס בע״מ' where plant_id = $1`, [reference]);
  await raw(REFERENCE_BLOCK);
  // the production id exists but is not the first plant here: refuse to guess
  await raw(`insert into plants (id, name, created_at) values ('00000000-0000-4000-8000-000000000001', 'אות הזהב', now()) on conflict do nothing`);
  await assert.rejects(raw(REFERENCE_BLOCK), /refusing to guess/);
  await raw(`delete from plants where id = '00000000-0000-4000-8000-000000000001'`);
});

test("bootstrap brings the plant's own profile to the screen, and only its own", async () => {
  const a = await plant("מפעל א");
  await raw(`insert into plant_profile (plant_id, name_he, tax_id) values ($1, 'מפעל א בע״מ', '1')`, [a.plantId]);
  const b = await plant("מפעל ב");
  asUser(a.uid);
  assert.equal(must(await api.bootstrap({ plantName: "" } as never)).docProfile?.nameHe, "מפעל א בע״מ");
  asUser(b.uid);
  assert.equal(must(await api.bootstrap({ plantName: "" } as never)).docProfile?.nameHe, "");
  const ref = (await raw(`select user_id from members where plant_id = $1`, [reference]))[0] as { user_id: string };
  asUser(ref.user_id);
  assert.equal(must(await api.bootstrap({ plantName: "" } as never)).docProfile?.taxId, "51-900003-8");
});

test("mail recipients come from the plant: the reference plant's lists as before, a new plant none", async () => {
  const sql = await getSql();
  assert.deepEqual(await plantRecipients(sql, reference, "materials"), ["user18@example.com", "user3@example.com"]);
  assert.deepEqual(await plantRecipients(sql, reference, "meals_month"), ["user25@example.com", "user18@example.com", "user26@example.com", "user3@example.com"]);
  const { plantId } = await plant("מפעל בלי נמענים");
  assert.deepEqual(await plantRecipients(sql, plantId, "materials"), []);
  assert.deepEqual(await plantRecipients(sql, plantId, "meals_month"), []);
});

test("the settings screen (plantProfileSave): owner and admin only, its own plant only; recipients cleaned; a changed field drops the exact wording", async () => {
  const { uid, plantId } = await plant("מפעל הגדרות");
  const other = await plant("מפעל שכן");
  asUser(uid);
  const make = async (name: string, roles: string[]) => {
    const email = `${name}-${crypto.randomUUID().slice(0, 6)}@t.test`;
    asUser(uid);
    must(await api.createOperator({ name, email, password: "12345678", role: "manager", roles } as never));
    return ((await raw(`select id from "user" where email = $1`, [email]))[0] as { id: string }).id;
  };
  const admin = await make("אדמין", ["admin"]);
  const sales = await make("מכירות", ["sales"]);

  asUser(sales);
  const refused = await api.plantProfileGet();
  assert.equal(refused.ok, false, "sales may not open it");
  assert.equal((await api.plantProfileSave({ nameHe: "x" } as never)).ok, false);

  asUser(admin);
  const empty = must(await api.plantProfileGet());
  assert.equal(empty.profile.nameHe, "");
  const saved = must(
    await api.plantProfileSave({
        nameHe: "  מפעל   הגדרות בע״מ ",
        taxId: "51-111111-1",
        logoUrl: "https://evil.test/x.png",
        markUrl: "/brand/../../etc/passwd",
        lines: { "quote.address": "from the browser" },
        recipients: { materials: "Office@Plant.test, not-an-address; buyer@plant.test office@plant.test", meals_month: "" },
        plantId: other.plantId,
    } as never),
  );
  assert.equal(saved.profile.nameHe, "מפעל הגדרות בע״מ", "spaces folded");
  assert.equal(saved.profile.logoUrl, "", "an outside image address is refused");
  assert.equal(saved.profile.markUrl, "", "a path outside /brand is refused");
  assert.deepEqual(saved.profile.lines, {}, "the exact wording never comes from the browser");
  assert.deepEqual(saved.profile.recipients, { materials: ["office@plant.test", "buyer@plant.test"] });
  assert.equal(((await raw(`select count(*)::int n from plant_profile where plant_id = $1`, [other.plantId]))[0] as { n: number }).n, 0, "the other plant untouched");
  // the audit log keeps what changed, without the addresses
  const log = (await raw(`select input, before, after from delivery_actions where plant_id = $1 and action = 'plantProfile'`, [plantId])) as { after: unknown }[];
  assert.equal(log.length, 1);
  assert.doesNotMatch(JSON.stringify(log[0]), /buyer@plant\.test/);

  // the reference plant's own wording stays while nothing printed changes, and goes when a printed field changes
  const ref = (await raw(`select user_id from members where plant_id = $1`, [reference]))[0] as { user_id: string };
  asUser(ref.user_id);
  const refView = must(await api.plantProfileGet());
  assert.ok(refView.ownLines >= 9);
  const same = must(await api.plantProfileSave({ ...refView.profile, recipients: { materials: "user18@example.com", meals_month: refView.profile.recipients.meals_month } } as never));
  assert.equal(same.ownLines, refView.ownLines, "only recipients changed: the documents keep their exact wording");
  const sql = await getSql();
  const out = await renderDocs(load, withProfile(await loadDocProfile(sql, reference)));
  assert.equal(out.quote + "\n", readFileSync(`${GOLDEN_DIR}/quote.html`, "utf8"), "still byte for byte");
  const moved = must(await api.plantProfileSave({ ...refView.profile, addressHe: "כתובת חדשה 1, נתניה" } as never));
  assert.equal(moved.ownLines, 0, "a printed field changed: the exact wording goes, the documents follow the fields");
  const after = await renderDocs(load, withProfile(await loadDocProfile(sql, reference)));
  assert.match(after.quote!, /כתובת חדשה 1, נתניה, טל\. 09-5550010, פקס: 09-5550011/);
  // put the reference row back for anything after this test
  await raw(`delete from plant_profile where plant_id = $1`, [reference]);
  await raw(REFERENCE_BLOCK);
});
