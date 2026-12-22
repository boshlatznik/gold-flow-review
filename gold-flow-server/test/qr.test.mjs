// The WhatsApp QR, drawn locally (the owner 2.12: shown big in the status window and on the setup's last page, also when the site cannot be
// reached): the squares are the qrcode library's own, the line the host reads carries them, the supervisor clears the code when the
// module ends, and the text never reaches the log.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createLogger } from "../app/src/log.mjs";
import { qrLine, qrRows } from "../app/src/qr.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

// the library from the core's own install (app/node_modules), as the bundle has it: not the site's node_modules
const qrcode = createRequire(join(dirname(fileURLToPath(import.meta.url)), "..", "app", "package.json"))("qrcode/lib/core/qrcode.js");
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "modules");
const text = "2@ABCDEFGHIJKLMNOP1234567890abcdefghij,noiseKEYnoiseKEYnoiseKEYnoiseKEYnoiseKEY12=,identityIDENTITYidentityIDENTITYide34=,advSECRETadvSECRETadvSECRETadvSECRET56=";

test("the squares are the library's, square, with the three finder patterns", () => {
  const rows = qrRows(text);
  const m = qrcode.create(text, { errorCorrectionLevel: "M" }).modules;
  assert.equal(rows.length, m.size);
  assert.ok(rows.every((r) => r.length === m.size && /^[01]+$/.test(r)));
  for (let y = 0; y < m.size; y++) for (let x = 0; x < m.size; x++) assert.equal(rows[y][x] === "1", !!m.get(y, x));
  const finder = (oy, ox) => [0, 6].every((d) => rows[oy + d].slice(ox, ox + 7) === "1111111") && rows[oy + 3].slice(ox, ox + 7) === "1011101";
  assert.ok(finder(0, 0) && finder(0, m.size - 7) && finder(m.size - 7, 0));
});

test("no text: no code; the host's line says so", () => {
  assert.equal(qrRows(""), null);
  assert.equal(qrRows(null), null);
  assert.deepEqual(JSON.parse(qrLine("whatsapp", null)), { t: "qr", module: "whatsapp", size: 0, rows: null });
  const line = JSON.parse(qrLine("whatsapp", text));
  assert.equal(line.t, "qr");
  assert.equal(line.size, line.rows.length);
  assert.ok(!JSON.stringify(line).includes("noiseKEY"), "the line carries squares, not the text");
});

test("the supervisor passes a new code on, a changed one too, clears it when linked and when the module ends; the log never has it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gf-qr-"));
  const log = createLogger({ dir, source: "core" });
  const seen = [];
  const sup = createSupervisor({ modules: [{ name: "whatsapp", file: join(fixtures, "qr.mjs") }], log, onQr: (name, q) => seen.push([name, q]) });
  t.after(() => sup.stop());
  sup.start();
  for (let i = 0; i < 100 && seen.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen.map(([n, q]) => [n, q && q.split(",")[0]]), [["whatsapp", "2@fixture-ref-one"], ["whatsapp", "2@fixture-ref-two"], ["whatsapp", null]]);
  await sup.stop();
  const logged = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("");
  assert.ok(!logged.includes("fixture-ref"), "the code to scan is never logged");
});

test("a module that dies while its code is shown: the code is cleared", async (t) => {
  const seen = [];
  const sup = createSupervisor({ modules: [{ name: "whatsapp", file: join(fixtures, "qr.mjs") }], log: { info() {}, warn() {}, error() {} }, onQr: (n, q) => seen.push(q), backoff: { firstMs: 5000, maxMs: 5000, stableMs: 60000, stopMs: 2000 } });
  t.after(() => sup.stop());
  sup.start();
  for (let i = 0; i < 100 && !seen.length; i++) await new Promise((r) => setTimeout(r, 10));
  await sup.stop();
  assert.equal(seen.at(-1), null);
});
