// A READ-ONLY client for the attendance clocks that speak the ZKTeco protocol over TCP port 4370 (the Lumen clock at Gold Letter: its
// software keeps att2000.mdb with CHECKINOUT, the standard ZKTeco Att2000 database). the owner 15.12.2026: the former IT person's PC, where the Lumen software
// pulled the punches every evening, is gone; the server reads the clock itself.
//
// It may send ONLY the commands in READ_ONLY below: connect, authenticate, read the sizes, read the attendance log through the buffer,
// read the clock's time, free the buffer and close. Nothing that clears, writes, sets the time, enables or disables the clock is in this
// file, and send() refuses any other command (gold-flow-server/test/lumen.test.mjs reads this source and checks it).
//
// Frame (TCP): 50 50 82 7D | u32 LE length | u16 command | u16 checksum | u16 session | u16 reply | data. The checksum and reply-id rules are
// the ones the clocks accept (the same as the widely used pyzk client): golden vector CMD_CONNECT = e8 03 17 fc 00 00 00 00.
import { connect as tcpConnect } from "node:net";

export const ZK_PORT = 4370;
export const CMD = Object.freeze({
  CONNECT: 1000,
  EXIT: 1001,
  AUTH: 1102,
  GET_FREE_SIZES: 50,
  GET_TIME: 201,
  PREPARE_BUFFER: 1503,
  READ_BUFFER: 1504,
  FREE_DATA: 1502,
});
/** the only commands this client sends */
export const READ_ONLY = new Set(Object.values(CMD));
/** the attendance log, the only thing PREPARE_BUFFER is asked for */
export const ATTLOG_RRQ = 13;
const REPLY = { ACK_OK: 2000, ACK_ERROR: 2001, ACK_DATA: 2002, UNAUTH: 2005, PREPARE_DATA: 1500, DATA: 1501 };
const USHRT_MAX = 65535;
const MAX_CHUNK = 0xffc0;

export function checksum(buf) {
  let sum = 0;
  let i = 0;
  for (; i + 1 < buf.length; i += 2) {
    sum += buf[i] | (buf[i + 1] << 8);
    if (sum > USHRT_MAX) sum -= USHRT_MAX;
  }
  if (i < buf.length) sum += buf[buf.length - 1];
  while (sum > USHRT_MAX) sum -= USHRT_MAX;
  sum = ~sum;
  while (sum < 0) sum += USHRT_MAX;
  return sum;
}

/** the 8-byte header + data of one command (without the TCP top) */
export function packet(command, data, session, reply) {
  const head = Buffer.alloc(8);
  head.writeUInt16LE(command, 0);
  head.writeUInt16LE(0, 2);
  head.writeUInt16LE(session, 4);
  head.writeUInt16LE(reply, 6);
  const sum = checksum(Buffer.concat([head, data]));
  let next = reply + 1;
  if (next >= USHRT_MAX) next -= USHRT_MAX;
  head.writeUInt16LE(sum, 2);
  head.writeUInt16LE(next, 6);
  return Buffer.concat([head, data]);
}

export function tcpFrame(body) {
  const top = Buffer.alloc(8);
  top.writeUInt16LE(0x5050, 0);
  top.writeUInt16LE(0x7d82, 2);
  top.writeUInt32LE(body.length, 4);
  return Buffer.concat([top, body]);
}

/** the authentication answer to a clock with a communication key (pyzk make_commkey, ticks 50) */
export function commKey(key, session, ticks = 50) {
  key = Number(key) >>> 0;
  let k = 0;
  for (let i = 0; i < 32; i++) k = key & (1 << i) ? ((k << 1) | 1) >>> 0 : (k << 1) >>> 0;
  k = (k + session) >>> 0;
  const b = Buffer.alloc(4);
  b.writeUInt32LE(k, 0);
  const x = [b[0] ^ 0x5a, b[1] ^ 0x4b, b[2] ^ 0x53, b[3] ^ 0x4f]; // "ZKSO"
  const swapped = [x[2], x[3], x[0], x[1]];
  const t = ticks & 0xff;
  return Buffer.from([swapped[0] ^ t, swapped[1] ^ t, t, swapped[3] ^ t]);
}

/** the clock's packed time: seconds counted in 31-day months of 12-month years from 2000 (local time of the clock, no zone) */
export function decodeTime(t) {
  const second = t % 60;
  t = Math.floor(t / 60);
  const minute = t % 60;
  t = Math.floor(t / 60);
  const hour = t % 24;
  t = Math.floor(t / 24);
  const day = (t % 31) + 1;
  t = Math.floor(t / 31);
  const month = (t % 12) + 1;
  const year = Math.floor(t / 12) + 2000;
  const p = (n) => String(n).padStart(2, "0");
  return `${year}-${p(month)}-${p(day)}T${p(hour)}:${p(minute)}:${p(second)}`;
}
export function encodeTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) throw new Error("bad time");
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  return (((y % 100) * 12 * 31 + (mo - 1) * 31 + d - 1) * 24 * 60 * 60 + (h * 60 + mi) * 60 + se) >>> 0;
}

/** 0 check-in, 1 check-out, 2 break-out, 3 break-in, 4 overtime-in, 5 overtime-out; anything else: no direction */
export const directionOf = (punch) => ({ 0: "in", 3: "in", 4: "in", 1: "out", 2: "out", 5: "out" })[punch] ?? "";

/**
 * The attendance log as the clock sends it: u32 total size, then fixed-size records. The size of a record is total / records (the sizes
 * command), else guessed from the total (40, 16 or 8 bytes). Records of 8 bytes carry only the clock's internal number (`uid`).
 */
export function parseAttendance(buf, records) {
  if (buf.length < 4) return [];
  const total = buf.readUInt32LE(0);
  const data = buf.subarray(4, 4 + total);
  let size = records > 0 ? Math.round(total / records) : 0;
  if (![8, 16, 40].includes(size)) size = total % 40 === 0 ? 40 : total % 16 === 0 ? 16 : 8;
  const out = [];
  for (let o = 0; o + size <= data.length; o += size) {
    const r = data.subarray(o, o + size);
    if (size === 40) {
      const user = r.subarray(2, 26).toString("latin1").replace(/\0.*$/s, "").trim();
      out.push({ user, at: decodeTime(r.readUInt32LE(27)), dir: directionOf(r[31]) });
    } else if (size === 16) {
      out.push({ user: String(r.readUInt32LE(0)), at: decodeTime(r.readUInt32LE(4)), dir: directionOf(r[9]) });
    } else {
      out.push({ user: `uid:${r.readUInt16LE(0)}`, at: decodeTime(r.readUInt32LE(3)), dir: directionOf(r[7]) });
    }
  }
  return out;
}

/** one connection to a clock: frames are read whole from the stream */
export async function openClock({ host, port = ZK_PORT, password = 0, timeoutMs = 8000, connect = tcpConnect }) {
  const sock = connect({ host, port });
  let buffered = Buffer.alloc(0);
  let waiting = null;
  let failed = null;
  const fail = (e) => {
    failed = e;
    if (waiting) waiting.reject(e);
  };
  sock.on("data", (d) => {
    buffered = Buffer.concat([buffered, d]);
    if (waiting) waiting.check();
  });
  sock.on("error", fail);
  sock.on("close", () => fail(new Error("the clock closed the connection")));
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no answer from ${host}:${port}`)), timeoutMs);
    sock.once("connect", () => (clearTimeout(t), resolve()));
    sock.once("error", (e) => (clearTimeout(t), reject(e)));
  }).catch((e) => {
    sock.destroy();
    throw e;
  });

  const frame = () =>
    new Promise((resolve, reject) => {
      if (failed) return reject(failed);
      const t = setTimeout(() => ((waiting = null), reject(new Error("the clock did not answer in time"))), timeoutMs);
      waiting = {
        reject: (e) => (clearTimeout(t), (waiting = null), reject(e)),
        check() {
          if (buffered.length < 8) return;
          if (buffered.readUInt16LE(0) !== 0x5050 || buffered.readUInt16LE(2) !== 0x7d82) return this.reject(new Error("not a ZK clock's answer"));
          const len = buffered.readUInt32LE(4);
          if (buffered.length < 8 + len) return;
          const body = buffered.subarray(8, 8 + len);
          buffered = buffered.subarray(8 + len);
          clearTimeout(t);
          waiting = null;
          resolve({ cmd: body.readUInt16LE(0), session: body.readUInt16LE(4), reply: body.readUInt16LE(6), data: body.subarray(8) });
        },
      };
      waiting.check();
    });

  let session = 0;
  let reply = USHRT_MAX - 1;
  async function send(command, data = Buffer.alloc(0)) {
    if (!READ_ONLY.has(command)) throw new Error(`refused: command ${command} is not a read`);
    sock.write(tcpFrame(packet(command, data, session, reply)));
    const r = await frame();
    reply = r.reply;
    return r;
  }
  /** the data of a command that may answer at once (DATA) or announce it (PREPARE_DATA, then DATA frames, then ACK) */
  async function dataOf(r) {
    if (r.cmd === REPLY.DATA) return r.data;
    if (r.cmd !== REPLY.PREPARE_DATA) return null;
    const size = r.data.readUInt32LE(0);
    const parts = [];
    let got = 0;
    while (got < size) {
      const f = await frame();
      if (f.cmd !== REPLY.DATA) throw new Error(`unexpected answer ${f.cmd} while reading`);
      parts.push(f.data);
      got += f.data.length;
    }
    const ack = await frame();
    if (ack.cmd !== REPLY.ACK_OK) throw new Error(`unexpected answer ${ack.cmd} after reading`);
    return Buffer.concat(parts).subarray(0, size);
  }

  try {
    const hello = await send(CMD.CONNECT);
    session = hello.session;
    if (hello.cmd === REPLY.UNAUTH) {
      const a = await send(CMD.AUTH, commKey(password, session));
      if (a.cmd !== REPLY.ACK_OK) throw new Error("the clock refused the communication key (set it in the server's settings: lumen.password)");
    } else if (hello.cmd !== REPLY.ACK_OK) throw new Error(`the clock refused the connection (${hello.cmd})`);
  } catch (e) {
    sock.destroy();
    throw e;
  }

  return {
    /** how many attendance records the clock holds */
    async records() {
      const r = await send(CMD.GET_FREE_SIZES);
      if (r.data.length < 80) return 0;
      return r.data.readInt32LE(8 * 4);
    },
    /** the clock's own time, as it shows it (local, no zone) */
    async time() {
      const r = await send(CMD.GET_TIME);
      return r.data.length >= 4 ? decodeTime(r.data.readUInt32LE(0)) : null;
    },
    /** the whole attendance log, read through the clock's buffer, then the buffer freed. The log on the clock is not touched */
    async attendance() {
      const n = await this.records();
      if (n <= 0) return [];
      const ask = Buffer.alloc(11);
      ask.writeInt8(1, 0);
      ask.writeInt16LE(ATTLOG_RRQ, 1);
      ask.writeInt32LE(0, 3);
      ask.writeInt32LE(0, 7);
      const r = await send(CMD.PREPARE_BUFFER, ask);
      let buf = await dataOf(r);
      if (!buf) {
        if (r.cmd !== REPLY.ACK_OK || r.data.length < 5) throw new Error(`the clock did not prepare the log (${r.cmd})`);
        const size = r.data.readUInt32LE(1);
        const parts = [];
        for (let start = 0; start < size; start += MAX_CHUNK) {
          const ask2 = Buffer.alloc(8);
          ask2.writeInt32LE(start, 0);
          ask2.writeInt32LE(Math.min(MAX_CHUNK, size - start), 4);
          const c = await dataOf(await send(CMD.READ_BUFFER, ask2));
          if (!c) throw new Error("the clock did not send a part of the log");
          parts.push(c);
        }
        buf = Buffer.concat(parts);
      }
      await send(CMD.FREE_DATA).catch(() => {});
      return parseAttendance(buf, n);
    },
    async close() {
      try {
        await send(CMD.EXIT);
      } catch {
        /* closing anyway */
      }
      sock.destroy();
    },
  };
}
