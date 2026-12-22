// Migration 0337 (the owner 6.12.2026 via the CTO): customer WhatsApp sending on for the plant; nothing else changes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw } from "@/lib/db";

const SQL = readFileSync(new URL("../../migrations/0337_wa_sign_on.sql", import.meta.url), "utf8");
const P = "00000000-0000-4000-8000-000000000001";
const row = async () => (await raw(`select enabled, dry_run, link_hours, per_signer_day from wa_sign_settings where plant_id = $1`, [P]))[0] as any;

test("0337 without the plant does nothing", async () => {
  await raw(`delete from plants where id = $1`, [P]);
  await raw(SQL);
  assert.equal(await row(), undefined);
});

test("0337 turns the plant's sending on, live (not a dry run), keeping the other settings", async () => {
  await raw(`insert into plants (id, name) values ($1, 'מפעל 0337') on conflict do nothing`, [P]);
  await raw(`insert into wa_sign_settings (plant_id, enabled, dry_run, link_hours, per_signer_day) values ($1, false, true, 48, 5) on conflict (plant_id) do update set enabled = false, dry_run = true, link_hours = 48, per_signer_day = 5`, [P]);
  await raw(SQL);
  assert.deepEqual(await row(), { enabled: true, dry_run: false, link_hours: 48, per_signer_day: 5 });
});

test("0337 with no stored row creates it on, and a re-run changes nothing", async () => {
  await raw(`delete from wa_sign_settings where plant_id = $1`, [P]);
  await raw(SQL);
  const first = await row();
  assert.deepEqual([first.enabled, first.dry_run], [true, false]);
  await raw(`update wa_sign_settings set dry_run = true where plant_id = $1`, [P]);
  await raw(SQL);
  assert.equal((await row()).dry_run, true, "already on: the re-run leaves the owner's later choice alone");
});
