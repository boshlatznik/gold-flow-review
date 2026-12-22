// The entrance clock from the server (the owner 13.12.2026, plan items 1, 5, 8C): the code by the README contract (golden vectors), drawn by the
// site's clock, served on the LAN with no script, and a start page that falls back from GOLD SERVER to MAIN SERVER.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { codeAt, msToNextStep, punchUrl, qrTextAt, stepOf } from "../app/src/kiosk-code.mjs";
import { createKioskPage, qrTable } from "../app/src/kiosk-page.mjs";
import { cleanKiosks, createKioskStore, KIOSK_FILE } from "../app/src/kiosk-store.mjs";
import { qrRows } from "../app/src/qr.mjs";
import { MODULES } from "../app/src/modules.mjs";

// attendance-kiosk/README.md "The contract": secret bytes 00..1f
const SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const DEV = { id: "abcdefghij", name: "כניסה ראשית", secret: SECRET };
const URL_BASE = "https://gold-mes.vercel.app/punch";

test("the golden vectors of the contract (the same as GoldFlowKiosk.exe, kiosk.html and the site)", () => {
  assert.equal(stepOf(1796745600 * 1000), 119783040);
  assert.equal(codeAt(SECRET, 119783040), "61676527");
  assert.equal(codeAt(SECRET, stepOf(1796745614 * 1000)), "61676527");
  assert.equal(stepOf(1796745615 * 1000), 519000020);
  assert.equal(codeAt(SECRET, 519000020), "74237817");
  assert.equal(codeAt(SECRET, stepOf(1797000000 * 1000)), "47613178");
  assert.equal(punchUrl(`${URL_BASE}/`, "abcdefghij", 119783040, "61676527"), `${URL_BASE}?k=abcdefghij&t=119783040&c=61676527`);
  assert.equal(msToNextStep(1796745600 * 1000), 15000);
  assert.equal(msToNextStep(1796745614 * 1000 + 600), 400);
});

// a fake request / response pair for the handler
async function get(handle, path, { ip = "10.20.30.40", method = "GET", host = "gold-server:8788" } = {}) {
  const res = { status: 0, headers: {}, body: "" };
  await handle(
    { method, url: path, headers: { host }, socket: { remoteAddress: ip } },
    {
      writeHead(s, h) {
        res.status = s;
        res.headers = h;
      },
      end(b) {
        res.body = b === undefined ? "" : Buffer.isBuffer(b) ? b : String(b);
      },
    },
  );
  return res;
}
const plantData = () => ({ plant: "אות הזהב", url: URL_BASE, devices: [DEV], servers: ["http://GOLD-SERVER:8788", "http://MAIN-SERVER:8788"] });

test("the clock page: no script, the QR of the step by the synced clock, refresh just after the next step; LAN only, GET only", async () => {
  const at = 1796745614 * 1000 + 600; // 400 ms before step 519000020
  const handle = createKioskPage({ data: plantData, now: () => at });
  const r = await get(handle, "/kiosk/abcdefghij");
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.body, /<script|javascript:|\son[a-z]+=/i, "no script at all (8C)");
  assert.doesNotMatch(r.body, new RegExp(SECRET), "the secret never leaves the server");
  assert.match(r.body, /<meta http-equiv="refresh" content="1">/, "0.4 s to the step + 0.4 s → 1 s");
  assert.equal(r.headers["x-gf-step"], "119783040");
  assert.ok(r.body.includes(qrTable(qrRows(`${URL_BASE}?k=abcdefghij&t=119783040&c=61676527`), 10)), "the QR of the step's code");
  assert.match(r.body, /אות הזהב/);
  assert.match(r.body, /סרקו להחתמה/);
  assert.match(r.body, /Scan to clock in/);
  assert.match(r.headers["content-security-policy"], /default-src 'none'/);
  assert.doesNotMatch(r.headers["content-security-policy"], /script-src/);

  const fresh = await get(createKioskPage({ data: plantData, now: () => 1796745615 * 1000 }), "/kiosk/abcdefghij?px=6");
  assert.match(fresh.body, /<meta http-equiv="refresh" content="16">/, "a whole step + 0.4 s");
  assert.ok(fresh.body.includes(qrTable(qrRows(qrTextAt(URL_BASE, DEV, 1796745615 * 1000)), 6)), "?px sets the square");
  assert.equal(fresh.headers["x-gf-step"], "519000020", "the next step (code 74237817)");

  assert.equal((await get(handle, "/kiosk/abcdefghij", { ip: "8.8.8.8" })).status, 403, "only the local network");
  assert.equal((await get(handle, "/kiosk/abcdefghij", { ip: "::ffff:192.168.1.20" })).status, 200);
  assert.equal((await get(handle, "/kiosk/abcdefghij", { method: "POST" })).status, 405);
  assert.equal((await get(handle, "/kiosk/zzzzzzzzzz")).status, 404, "an unknown clock");
  assert.equal((await get(handle, "/kiosk/../etc")).status, 404);
  const waiting = await get(createKioskPage({ data: () => null, now: () => at }), "/kiosk/abcdefghij");
  assert.equal(waiting.status, 503, "no list yet: the page waits and retries");
  assert.match(waiting.body, /refresh" content="15"/);
});

test("the QR table decodes back to the same squares (colspans add up to the full width, quiet zone of 4)", () => {
  const rows = qrRows(`${URL_BASE}?k=abcdefghij&t=119783040&c=61676527`);
  const html = qrTable(rows, 10);
  const trs = html.match(/<tr>.*?<\/tr>/g);
  assert.equal(trs.length, rows.length + 8);
  const back = trs.map((tr) => [...tr.matchAll(/<td class="(d|l)"(?: colspan="(\d+)")?/g)].map((m) => (m[1] === "d" ? "1" : "0").repeat(Number(m[2] ?? 1))).join(""));
  assert.deepEqual(back.slice(4, -4).map((r) => r.slice(4, -4)), rows);
  assert.ok(back.every((r) => r.length === rows.length + 8));
  assert.ok(html.split("<td").length - 1 < rows.length * rows.length, "fewer cells than squares (light for IE8)");
});

test("the start page: the servers in the site's order (GOLD SERVER, then MAIN SERVER), then this one; its script picks one, holds no secret", async () => {
  const handle = createKioskPage({ data: plantData, now: () => Date.now() });
  const r = await get(handle, "/start/abcdefghij", { host: "10.20.30.5:8788" });
  assert.equal(r.status, 200);
  assert.match(r.body, /<iframe id="f" src="http:\/\/GOLD-SERVER:8788\/kiosk\/abcdefghij"/);
  assert.ok(r.body.includes('var S=["http://GOLD-SERVER:8788","http://MAIN-SERVER:8788","http://10.20.30.5:8788"]'));
  assert.doesNotMatch(r.body, new RegExp(SECRET));
  assert.doesNotMatch(r.body, /=>|\blet\b|\bconst\b|fetch\(|JSON\./, "ES3 for IE8");
  assert.equal((await get(handle, "/alive.gif?k=abcdefghij")).status, 200);
  assert.equal((await get(handle, "/alive.gif?k=abcdefghij")).headers["content-type"], "image/gif");
  assert.equal((await get(handle, "/alive.gif?k=zzzzzzzzzz")).status, 404, "an unknown clock: the start page tries the next server");
  assert.equal((await get(createKioskPage({ data: () => null, now: Date.now }), "/alive.gif?k=abcdefghij")).status, 404, "no list: not this server");
});

test("the store: only clean fields from the site, kept on disk for a restart without internet, the clock by the site's time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-kiosk-"));
  try {
    let t = 1_000_000;
    const answer = {
      ok: true,
      now: 1_005_000 + 500,
      plant: "אות הזהב",
      url: URL_BASE,
      devices: [DEV, { id: "BAD", secret: SECRET }, { id: "klmnopqrst", secret: "short" }, { ...DEV, id: "zzzzzzzzzz", extra: "x" }],
      servers: [{ computer: "GOLD-SERVER" }, { computer: "MAIN-SERVER" }, { computer: "bad name<" }],
    };
    const site = async (path) => {
      assert.equal(path, "/api/server/kiosks");
      t += 1000; // the round trip: sent at 1_000_000, received at 1_001_000
      return new Response(JSON.stringify(answer));
    };
    const store = createKioskStore({ site, dir, port: 8788, clock: () => t });
    assert.equal(store.data(), null);
    const r = await store.pull();
    assert.deepEqual(r, { changed: true, devices: 2 });
    assert.deepEqual(store.data().devices.map((d) => d.id), ["abcdefghij", "zzzzzzzzzz"]);
    assert.deepEqual(Object.keys(store.data().devices[1]).sort(), ["id", "name", "secret"]);
    assert.deepEqual(store.data().servers, ["http://GOLD-SERVER:8788", "http://MAIN-SERVER:8788"]);
    assert.equal(store.now() - t, 1_005_500 - 1_000_500, "offset = site − middle of the round trip");
    assert.equal(store.facts().offsetMs, 5000);
    assert.doesNotMatch(JSON.stringify(store.facts()), new RegExp(SECRET), "the state carries no secret");

    // a restart with no internet: the list and the offset come back from disk
    const again = createKioskStore({ site: async () => { throw new Error("offline"); }, dir, port: 8788, clock: () => t });
    assert.deepEqual(again.data(), store.data());
    assert.equal(again.now(), store.now());
    await assert.rejects(again.pull(), /offline/);
    assert.deepEqual(again.data(), store.data(), "a failed pull keeps the list");
    assert.ok(JSON.parse(readFileSync(join(dir, KIOSK_FILE), "utf8")).kiosks.devices.length === 2);

    // a slow round trip does not move the clock
    const slow = createKioskStore({ site: async () => { t += 9000; return new Response(JSON.stringify({ ...answer, now: 0 })); }, dir, port: 8788, clock: () => t });
    await slow.pull();
    assert.equal(slow.facts().offsetMs, 5000);
    // refused by the site: an error, the list stays
    const refused = createKioskStore({ site: async () => new Response(JSON.stringify({ ok: false, error: "attendance module off" }), { status: 409 }), dir, port: 8788, clock: () => t });
    await assert.rejects(refused.pull(), /409: attendance module off/);
    assert.equal(refused.data().devices.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cleanKiosks refuses what is not the site's answer", () => {
  assert.equal(cleanKiosks(null), null);
  assert.equal(cleanKiosks({ ok: false }), null);
  assert.equal(cleanKiosks({ ok: true, devices: [], url: "http://plain" }), null, "the punch address is https");
  assert.equal(cleanKiosks({ ok: true, devices: [], url: 'https://x/"><script>' }), null);
  assert.deepEqual(cleanKiosks({ ok: true, devices: [], url: URL_BASE }), { plant: "", url: URL_BASE, devices: [], servers: [] });
});

test("the module is compiled in", () => {
  assert.ok(MODULES.includes("kiosk"));
});
