// The entrance computer's one-time setup from the server (the owner 15.12.2026: "השעון של הmain server אמור לתת את השעה"; the former IT person's PC, the XP's
// time source, is gone). Proofs: the file is ASCII with CRLF (cmd.exe on a Hebrew XP), sets the time from the server the XP reached first,
// then the plant's others, then time.windows.com, saves what it changes before changing it, opens the server's start page at logon,
// moves GoldFlowKiosk.exe's shortcut aside without deleting anything, and the undo puts every saved thing back. Served on the LAN only,
// for a known clock only, by the address the XP used; it holds no secret. The site's server address (ip) reaches the start page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { peerList, setupCmd, undoCmd, TASK, RUN_VALUE } from "../app/src/entrance-setup.mjs";
import { createKioskPage } from "../app/src/kiosk-page.mjs";
import { cleanKiosks, isLanIp, lanIps } from "../app/src/kiosk-store.mjs";

const SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const DEV = { id: "abcdefghij", name: "כניסה ראשית", secret: SECRET };
const data = () => ({
  plant: "אות הזהב",
  url: "https://gold-mes.vercel.app/punch",
  devices: [DEV],
  servers: ["http://10.20.30.163:8788", "http://MAIN-SERVER:8788"],
  hosts: ["10.20.30.163", "MAIN-SERVER"],
});

async function get(handle, path, { ip = "10.20.30.46", local = "10.20.30.20", method = "GET", host = "10.20.30.20:8788" } = {}) {
  const res = { status: 0, headers: {}, body: "" };
  await handle(
    { url: path, method, headers: { host }, socket: { remoteAddress: ip, localAddress: local } },
    {
      writeHead(status, headers) {
        res.status = status;
        res.headers = headers ?? {};
      },
      end(b) {
        res.body = String(b ?? "");
      },
    },
  );
  return res;
}

test("the peer list: each host once, in order, client mode with a fixed interval, time.windows.com last; bad names dropped", () => {
  assert.equal(peerList(["10.20.30.20", "10.20.30.163", "10.20.30.20", "bad name", "a&b"]), "10.20.30.20,0x9 10.20.30.163,0x9 time.windows.com,0x9");
  assert.equal(peerList([]), "time.windows.com,0x9");
});

test("the setup file: ASCII + CRLF, saves first, the time from this server then the others, the start page at logon, the exe aside", () => {
  const f = setupCmd({ id: "abcdefghij", server: "10.20.30.20", port: 8788, peers: ["10.20.30.163", "MAIN-SERVER"], computer: "MAIN_SERVER".replace("_", "-"), at: new Date("2026-12-15T19:00:00Z") });
  assert.match(f, /^[\x20-\x7e\r\n]*$/, "ASCII only (a Hebrew XP's cmd.exe)");
  assert.ok(!/[^\r]\n/.test(f), "every line ends in CRLF");
  assert.ok(f.indexOf('reg export "%W32%"') < f.indexOf("w32tm /config"), "the Windows Time values are saved before they change");
  assert.match(f, /w32tm \/config \/manualpeerlist:"10\.0\.0\.20,0x9 10\.0\.0\.163,0x9 MAIN-SERVER,0x9 time\.windows\.com,0x9" \/syncfromflags:manual \/update/);
  assert.match(f, /SpecialPollInterval \/t REG_DWORD \/d 900/, "every 15 minutes (the XP drifts 7 s an hour)");
  assert.match(f, /iexplore\.exe\\" -k http:\/\/10\.0\.0\.20:8788\/start\/abcdefghij" \/f/, "IE full screen on the start page at logon");
  assert.ok(f.includes(`/v "${RUN_VALUE}"`));
  assert.match(f, /time-sync-setup\.bat/, "the old 30-minute task (the former IT person's PC) now calls the new time file");
  assert.ok(f.indexOf('copy /y "%~1" "%BK%\\time-sync-setup.bat"') < f.indexOf('> "%~1" echo @call'), "the old file is copied aside before it is replaced");
  assert.ok(f.includes(`schtasks /create /tn "${TASK}"`), "else a task of its own");
  assert.match(f, /move \/y "%%~fF" "%BK%\\startup\\"/, "GoldFlowKiosk.exe's shortcut is moved aside");
  assert.doesNotMatch(f, /\bdel\b|\berase\b|\brd\b|\brmdir\b|format |reg delete/i, "the setup deletes nothing");
  assert.doesNotMatch(f, new RegExp(SECRET), "no secret");
  assert.match(f, /http:\/\/10\.0\.0\.20:8788\/undo\/abcdefghij\.cmd/, "says where the undo is");
  assert.throws(() => setupCmd({ id: "../x", server: "10.20.30.20", port: 8788, peers: [] }), /device id/);
  assert.throws(() => setupCmd({ id: "abcdefghij", server: "a b", port: 8788, peers: [] }), /server address/);
});

test("the undo puts back what the setup saved, and only that", () => {
  const u = undoCmd({ id: "abcdefghij", server: "10.20.30.20", port: 8788 });
  assert.match(u, /^[\x20-\x7e\r\n]*$/);
  assert.match(u, /reg import "%BK%\\w32time\.reg"/, "the Windows Time values");
  assert.match(u, /time-sync-setup\.path.*copy \/y "%BK%\\time-sync-setup\.bat"/, "the old time-sync-setup.bat");
  assert.ok(u.includes(`schtasks /delete /tn "${TASK}" /f`));
  assert.ok(u.includes(`reg delete "%RUN%" /v "${RUN_VALUE}" /f`), "only the logon value the setup added");
  assert.match(u, /from\.txt.*move \/y/, "GoldFlowKiosk.exe's shortcut goes back where it was");
  assert.match(u, /Nothing to undo/);
});

test("served on the LAN: the page with the links, the setup by the address the XP used, a known clock only, no secret", async () => {
  const handle = createKioskPage({ data, now: () => Date.now(), computer: () => "MAIN-SERVER" });
  const index = await get(handle, "/");
  assert.equal(index.status, 200);
  assert.match(index.body, /href="\/setup\/abcdefghij\.cmd"/);
  assert.match(index.body, /href="\/undo\/abcdefghij\.cmd"/);
  assert.match(index.body, /הגדרה חד-פעמית/);
  assert.match(index.body, /One-time setup/);
  assert.doesNotMatch(index.body, new RegExp(SECRET));
  assert.doesNotMatch(index.body, /<script/i);

  const setup = await get(handle, "/setup/abcdefghij.cmd", { local: "::ffff:10.20.30.20" });
  assert.equal(setup.status, 200);
  assert.match(setup.headers["content-disposition"], /attachment; filename="goldflow-entrance-setup\.cmd"/);
  assert.match(setup.body, /manualpeerlist:"10\.0\.0\.20,0x9 10\.0\.0\.163,0x9 MAIN-SERVER,0x9 time\.windows\.com,0x9"/, "this server first (the address the XP reached), then the plant's others");
  assert.match(setup.body, /-k http:\/\/10\.0\.0\.20:8788\/start\/abcdefghij/);
  assert.doesNotMatch(setup.body, new RegExp(SECRET));
  assert.equal((await get(handle, "/undo/abcdefghij.cmd")).status, 200);
  assert.equal((await get(handle, "/setup/zzzzzzzzzz.cmd")).status, 404, "an unknown clock");
  assert.equal((await get(handle, "/setup/abcdefghij.cmd", { ip: "8.8.8.8" })).status, 403, "the local network only");
  assert.equal((await get(handle, "/setup/abcdefghij.cmd", { method: "POST" })).status, 405);
  assert.equal((await get(createKioskPage({ data: () => null, now: Date.now }), "/setup/abcdefghij.cmd")).status, 404, "no list from the site yet");
});

test("the server's address from the site reaches the start page; a name stays a name; only private IPv4s count", () => {
  const c = cleanKiosks({
    ok: true,
    url: "https://gold-mes.vercel.app/punch",
    devices: [],
    servers: [{ computer: "GOLD-SERVER", ip: "10.20.30.163" }, { computer: "MAIN-SERVER", ip: "8.8.8.8" }, { computer: "GOLD-SERVER", ip: "10.20.30.9" }],
  });
  assert.deepEqual(c.servers, [{ computer: "GOLD-SERVER", ip: "10.20.30.163" }, { computer: "MAIN-SERVER", ip: "" }]);
  assert.ok(isLanIp("192.168.1.5") && isLanIp("172.20.0.1") && !isLanIp("172.32.0.1") && !isLanIp("10.20.30.300") && !isLanIp("<x>"));
  assert.deepEqual(
    lanIps({ lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }], eth: [{ family: "IPv6", address: "fe80::1" }, { family: "IPv4", address: "10.20.30.20" }], vpn: [{ family: 4, address: "100.64.0.2" }] }),
    ["10.20.30.20"],
  );
});

test("the store hands the start page and the setup the server's address when the site knows it, its name otherwise; kept across a restart", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createKioskStore } = await import("../app/src/kiosk-store.mjs");
  const dir = mkdtempSync(join(tmpdir(), "gf-entrance-"));
  try {
    const answer = { ok: true, now: Date.now(), plant: "p", url: "https://gold-mes.vercel.app/punch", devices: [DEV], servers: [{ computer: "GOLD-SERVER", ip: "10.20.30.163" }, { computer: "MAIN-SERVER" }] };
    const store = createKioskStore({ site: async () => new Response(JSON.stringify(answer)), dir, port: 8788 });
    await store.pull();
    assert.deepEqual(store.data().servers, ["http://10.20.30.163:8788", "http://MAIN-SERVER:8788"]);
    assert.deepEqual(store.data().hosts, ["10.20.30.163", "MAIN-SERVER"]);
    const again = createKioskStore({ site: async () => { throw new Error("offline"); }, dir, port: 8788 });
    assert.deepEqual(again.data().hosts, ["10.20.30.163", "MAIN-SERVER"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
