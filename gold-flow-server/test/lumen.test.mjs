// The Lumen bridge (the owner 15.12.2026: the punches of the Lumen clock reach the site from the server, instead of the 20:00 task on the former IT person's PC).
// Proofs: the ZK frames are the ones clocks accept (golden CMD_CONNECT), the client can only read (a closed list of commands, checked in
// its source too), the attendance log is read whole in both ways a clock answers and parsed in its three record sizes, the communication
// key is answered, and the bridge sends the site only the last days, finds the clock on its own network, and keeps the address it found.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checksum, CMD, commKey, decodeTime, directionOf, encodeTime, openClock, packet, parseAttendance, READ_ONLY, tcpFrame } from "../app/src/zk.mjs";
import { createLumen, LUMEN_FILE, recent, subnetHosts } from "../app/src/lumen.mjs";
import { MODULES } from "../app/src/modules.mjs";

const rec40 = (user, at, punch) => {
  const b = Buffer.alloc(40);
  b.writeUInt16LE(7, 0);
  b.write(user, 2, "latin1");
  b[26] = 1;
  b.writeUInt32LE(encodeTime(at), 27);
  b[31] = punch;
  return b;
};
const logOf = (records) => {
  const body = Buffer.concat(records);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
};

test("frames: the golden CMD_CONNECT, the checksum, the reply id wraps", () => {
  assert.equal(packet(CMD.CONNECT, Buffer.alloc(0), 0, 65534).toString("hex"), "e80317fc00000000");
  assert.equal(tcpFrame(Buffer.from("e80317fc00000000", "hex")).toString("hex"), "5050827d08000000e80317fc00000000");
  assert.equal(checksum(Buffer.from([0xff, 0xff, 0xff, 0xff])), 65534);
  assert.equal(commKey(0, 0).length, 4);
  assert.notDeepEqual(commKey(1234, 77), commKey(1234, 77 + 256), "the key answer depends on the session");
  assert.notDeepEqual(commKey(1234, 77), commKey(4321, 77), "and on the key");
});

test("the client can only read: a closed list of commands, and no other command number in its source", async () => {
  assert.deepEqual([...READ_ONLY].sort((a, b) => a - b), [50, 201, 1000, 1001, 1102, 1502, 1503, 1504]);
  const src = readFileSync(fileURLToPath(new URL("../app/src/zk.mjs", import.meta.url)), "utf8");
  // the writing commands of the protocol (clear log 15, clear data 14, clear admin 20, set time 202, enable 1002, disable 1003, write user 8,
  // delete user 18, restart 1004, power off 1005) are not in the list, and the one place that writes to the clock checks the list first
  for (const n of [14, 15, 20, 202, 1002, 1003, 8, 18, 1004, 1005]) assert.ok(!READ_ONLY.has(n), `no command ${n}`);
  assert.equal(src.match(/sock\.write\(/g).length, 1, "one place writes to the clock");
  assert.ok(src.indexOf("if (!READ_ONLY.has(command)) throw") < src.indexOf("sock.write("), "and it refuses anything not in the list first");
});

test("times and directions as the clock packs them", () => {
  for (const s of ["2026-12-15T07:47:12", "2000-01-01T00:00:00", "2031-02-28T23:59:59"]) assert.equal(decodeTime(encodeTime(s)), s);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(directionOf), ["in", "out", "out", "in", "in", "out", ""]);
});

test("the attendance log in its three record sizes", () => {
  assert.deepEqual(parseAttendance(logOf([rec40("3288", "2026-12-15T07:01:02", 0), rec40("33212", "2026-12-15T16:30:00", 1)]), 2), [
    { user: "3288", at: "2026-12-15T07:01:02", dir: "in" },
    { user: "33212", at: "2026-12-15T16:30:00", dir: "out" },
  ]);
  const r16 = Buffer.alloc(16);
  r16.writeUInt32LE(3288, 0);
  r16.writeUInt32LE(encodeTime("2026-12-14T06:59:00"), 4);
  r16[9] = 0;
  assert.deepEqual(parseAttendance(logOf([r16]), 1), [{ user: "3288", at: "2026-12-14T06:59:00", dir: "in" }]);
  const r8 = Buffer.alloc(8);
  r8.writeUInt16LE(12, 0);
  r8.writeUInt32LE(encodeTime("2026-12-14T17:00:00"), 3);
  r8[7] = 1;
  assert.deepEqual(parseAttendance(logOf([r8]), 1), [{ user: "uid:12", at: "2026-12-14T17:00:00", dir: "out" }]);
  assert.deepEqual(parseAttendance(Buffer.alloc(2), 0), []);
});

/** a fake ZK clock on a local port: answers the read commands, records every command it got */
async function fakeClock({ log, password = 0, chunked = false, time = "2026-12-15T20:30:00" }) {
  const got = [];
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    let session = 4321;
    const reply = (cmd, data = Buffer.alloc(0), reqReply = 0) => {
      const head = Buffer.alloc(8);
      head.writeUInt16LE(cmd, 0);
      head.writeUInt16LE(session, 4);
      head.writeUInt16LE(reqReply, 6);
      sock.write(tcpFrame(Buffer.concat([head, data])));
    };
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8 && buf.length >= 8 + buf.readUInt32LE(4)) {
        const body = buf.subarray(8, 8 + buf.readUInt32LE(4));
        buf = buf.subarray(8 + body.length);
        const cmd = body.readUInt16LE(0);
        const r = body.readUInt16LE(6);
        const data = body.subarray(8);
        got.push(cmd);
        if (cmd === CMD.CONNECT) reply(password ? 2005 : 2000, Buffer.alloc(0), r);
        else if (cmd === CMD.AUTH) reply(data.equals(commKey(password, session)) ? 2000 : 2005, Buffer.alloc(0), r);
        else if (cmd === CMD.GET_FREE_SIZES) {
          const f = Buffer.alloc(80);
          f.writeInt32LE(Math.round((log.length - 4) / 40), 32);
          reply(2000, f, r);
        } else if (cmd === CMD.GET_TIME) {
          const t = Buffer.alloc(4);
          t.writeUInt32LE(encodeTime(time), 0);
          reply(2000, t, r);
        } else if (cmd === CMD.PREPARE_BUFFER) {
          if (!chunked) reply(1501, log, r);
          else {
            const s = Buffer.alloc(9);
            s.writeUInt32LE(log.length, 1);
            reply(2000, s, r);
          }
        } else if (cmd === CMD.READ_BUFFER) {
          const start = data.readInt32LE(0);
          const size = data.readInt32LE(4);
          const part = log.subarray(start, start + size);
          const s = Buffer.alloc(4);
          s.writeUInt32LE(part.length, 0);
          reply(1500, s, r);
          reply(1501, part.subarray(0, 10), r);
          reply(1501, part.subarray(10), r);
          reply(2000, Buffer.alloc(0), r);
        } else if (cmd === CMD.FREE_DATA || cmd === CMD.EXIT) reply(2000, Buffer.alloc(0), r);
        else reply(2001, Buffer.alloc(0), r);
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { port: server.address().port, got, close: () => new Promise((r) => server.close(r)) };
}

test("a whole read from a clock: inline and through the buffer, with a communication key; only read commands go out", async () => {
  const log = logOf([rec40("3288", "2026-12-15T07:01:02", 0), rec40("3212", "2026-12-15T07:05:00", 0)]);
  for (const chunked of [false, true]) {
    const fake = await fakeClock({ log, password: 1234, chunked });
    try {
      const c = await openClock({ host: "127.0.0.1", port: fake.port, password: 1234, timeoutMs: 2000 });
      assert.equal(await c.time(), "2026-12-15T20:30:00");
      const a = await c.attendance();
      await c.close();
      assert.deepEqual(a.map((p) => p.user), ["3288", "3212"], chunked ? "through READ_BUFFER" : "inline DATA");
      assert.ok(fake.got.every((cmd) => READ_ONLY.has(cmd)), `only reads: ${fake.got}`);
      assert.ok(fake.got.includes(CMD.AUTH), "the key was answered");
    } finally {
      await fake.close();
    }
  }
  const wrong = await fakeClock({ log, password: 1234 });
  try {
    await assert.rejects(openClock({ host: "127.0.0.1", port: wrong.port, password: 999, timeoutMs: 2000 }), /communication key/);
  } finally {
    await wrong.close();
  }
});

test("only the last days go to the site, oldest first", () => {
  const p = [
    { user: "1", at: "2026-12-07T07:00:00", dir: "in" },
    { user: "1", at: "2026-12-15T07:00:00", dir: "in" },
    { user: "1", at: "2026-12-12T07:00:00", dir: "in" },
    { user: "1", at: "2026-12-08T23:59:59", dir: "out" },
    { user: "1", at: "bad", dir: "in" },
  ];
  assert.deepEqual(recent(p, "2026-12-15T20:30:00").map((x) => x.at), ["2026-12-12T07:00:00", "2026-12-15T07:00:00"]);
  assert.deepEqual(recent(p, null).map((x) => x.at), ["2026-12-12T07:00:00", "2026-12-15T07:00:00"], "no clock time: by the newest punch");
  assert.equal(subnetHosts(["10.20.30.20"]).length, 253);
  assert.ok(!subnetHosts(["10.20.30.20"]).includes("10.20.30.20"));
});

test("the bridge: finds the clock on its network, keeps the address, sends the site the last days, reports the counts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-lumen-"));
  try {
    const posts = [];
    const site = async (path, body) => {
      posts.push({ path, body });
      return new Response(JSON.stringify({ ok: true, mode: "watch", wouldAdd: body.punches.length, added: 0, unknown: 0 }));
    };
    const punches = [
      { user: "3288", at: "2026-12-15T07:00:00", dir: "in" },
      { user: "3288", at: "2026-12-01T07:00:00", dir: "in" },
    ];
    const opened = [];
    const openClock = async ({ host }) => {
      opened.push(host);
      if (host !== "10.20.30.77") throw new Error("not a clock");
      return { time: async () => "2026-12-15T20:30:00", attendance: async () => punches, close: async () => {} };
    };
    const probe = async (h) => h === "10.20.30.77" || h === "10.20.30.5";
    const l = createLumen({ site, dir, ips: () => ["10.20.30.20"], openClock, probe, now: () => new Date(2026, 11, 15, 20, 30, 30) });
    const r = await l.pass();
    assert.deepEqual(r, { mode: "watch", added: 0, wouldAdd: 1, unknown: 0, sent: 1 });
    assert.equal(posts[0].path, "/api/server/lumen-punches");
    assert.deepEqual(posts[0].body.punches, [punches[0]], "only the last 7 days");
    assert.equal(l.facts().host, "10.20.30.77");
    assert.equal(l.facts().clockOffsetS, -30, "the clock is 30 s behind this computer");
    assert.equal(JSON.parse(readFileSync(join(dir, LUMEN_FILE), "utf8")).host, "10.20.30.77", "the address it found is kept");

    // the next start goes straight to the kept address, no scan
    let scanned = 0;
    const again = createLumen({ site, dir, ips: () => ["10.20.30.20"], openClock, probe: async () => (scanned++, false) });
    await again.pass();
    assert.equal(scanned, 0);

    // nothing answers: a clear "no-clock", not a crash
    const none = createLumen({ site, dir: join(dir, "none"), ips: () => ["10.20.30.20"], openClock, probe: async () => false });
    await assert.rejects(none.pass(), (e) => e.code === "no-clock" && /lumen\.host/.test(e.message));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the module is compiled in", () => {
  assert.ok(MODULES.includes("lumen"));
});
