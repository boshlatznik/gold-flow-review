// Raw printing to TCP 9100 (the old agent's Send-Raw, docs/specs/gold-flow-server.md §5): connect, write the bytes, close. The result
// keeps apart "never connected" (nothing left this computer: the site may let the worker print again) and "broke during the write"
// (some bytes may have printed: unknown, never resent by itself, ADR-007 §6).
import { connect } from "node:net";

export const CONNECT_MS = 10_000;
export const WRITE_MS = 60_000;
/** the old agent waited 300 ms after the write before closing: some label printers drop a job closed at once */
export const SETTLE_MS = 300;

/**
 * @param {{ host: string, port: number }} target
 * @param {Buffer} bytes
 * @returns {Promise<{ ok: true } | { ok: false, sent: false | "unknown", error: string }>}
 */
export function sendOnce(target, bytes, { connectMs = CONNECT_MS, writeMs = WRITE_MS, settleMs = SETTLE_MS, dial = connect } = {}) {
  return new Promise((resolve) => {
    let connected = false;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(r);
    };
    const socket = dial({ host: target.host, port: target.port });
    socket.setNoDelay?.(true);
    let timer = setTimeout(() => finish({ ok: false, sent: false, error: "connect" }), connectMs);
    socket.once("connect", () => {
      connected = true;
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, sent: "unknown", error: "unknown" }), writeMs);
      socket.write(bytes, (err) => {
        if (err) return finish({ ok: false, sent: "unknown", error: "unknown" });
        socket.end(() => {
          clearTimeout(timer);
          timer = setTimeout(() => finish({ ok: true }), settleMs);
        });
      });
    });
    socket.once("error", () => finish(connected ? { ok: false, sent: "unknown", error: "unknown" } : { ok: false, sent: false, error: "connect" }));
  });
}

/** every copy one connection, as the old agent did; the first failure stops the rest (a later copy is never sent after an unknown one) */
export async function sendRaw(target, bytes, copies = 1, opts = {}) {
  for (let i = 0; i < Math.max(1, copies); i++) {
    const r = await sendOnce(target, bytes, opts);
    // a copy after the first that never connected: copies before it did print, so the whole job is unknown, not "nothing sent"
    if (!r.ok) return i > 0 && r.sent === false ? { ok: false, sent: "unknown", error: "unknown" } : r;
  }
  return { ok: true };
}
