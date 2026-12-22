// Config without a BOM (docs/specs/gold-flow-server.md §11, GOLD-SERVER 1.12: PS 5.1 wrote config.json with a BOM and JSON.parse
// crashed the host). Every reader strips a leading BOM; the writer never writes one.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hasBom, parseConfig, readConfig, stripBom, writeConfig } from "../app/src/config.mjs";

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const dir = mkdtempSync(join(tmpdir(), "gf-config-"));

test("a config with a BOM is read like one without, and the reader says it had one", () => {
  const file = join(dir, "bom.json");
  writeFileSync(file, Buffer.concat([BOM, Buffer.from('{"workerId":"gold-server","name":"שרת"}')]));
  assert.throws(() => JSON.parse(readFileSync(file, "utf8")), "the crash of 1.12: plain JSON.parse fails on the BOM");
  assert.deepEqual(readConfig(file), { config: { workerId: "gold-server", name: "שרת" }, bom: true });
  const plain = join(dir, "plain.json");
  writeFileSync(plain, '{"workerId":"gold-server"}');
  assert.deepEqual(readConfig(plain), { config: { workerId: "gold-server" }, bom: false });
});

test("two BOMs (a file saved twice through a BOM-adding tool, host-agent.ps1 on 1.12) are stripped too", () => {
  assert.equal(stripBom("\uFEFF\uFEFF{}"), "{}");
  assert.deepEqual(parseConfig("\uFEFF\uFEFF{\"a\":1}"), { a: 1 });
  assert.equal(stripBom("{}"), "{}");
});

test("the writer writes UTF-8 without a BOM, even when handed text that starts with one, and replaces the file whole", () => {
  const file = join(dir, "out.json");
  writeConfig(file, { name: "\uFEFFשרת", n: 1 });
  const bytes = readFileSync(file);
  assert.equal(hasBom(bytes), false);
  assert.deepEqual(JSON.parse(bytes.toString("utf8")), { name: "\uFEFFשרת", n: 1 }, "a BOM inside a value is data, not a file BOM");
  writeConfig(file, { n: 2 });
  assert.deepEqual(readConfig(file), { config: { n: 2 }, bom: false });
});

test("a broken or non-object config is a clear error naming the file, not a crash with no log", () => {
  assert.throws(() => parseConfig("{nope", "core.json"), /core\.json: not valid JSON/);
  assert.throws(() => parseConfig("[1,2]", "core.json"), /core\.json: must be a JSON object/);
  assert.throws(() => parseConfig("null", "core.json"), /must be a JSON object/);
});
