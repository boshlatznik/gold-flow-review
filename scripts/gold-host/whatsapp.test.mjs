// הוואטסאפ של הארוחות ב־GOLD-SERVER (הבעלים 30.11.2026: "תתקין וואטסאפ במחשב GOLD-SERVER"): מודול whatsapp של ה־host, public/gold-host/whatsapp/whatsapp.mjs.
// בלי וואטסאפ אמיתי ובלי רשת: socket מדומה, ספרייה מדומה. שום דבר לא נשלח.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connectWa, jidOf, makeWa, quietLogger, Store, takeLock, toMsg, wantsUpdate } from "../../public/gold-host/whatsapp/whatsapp.mjs";
import { runJob } from "../../public/gold-host/whatsapp/worker.mjs";

const GROUP = "120363000000000000@g.us";
const now = Math.floor(Date.now() / 1000);
const img = (id, o = {}) => ({
  key: { remoteJid: GROUP, id, fromMe: false, participant: "123456789012345@lid", participantAlt: "972500000001@s.whatsapp.net", ...o.key },
  pushName: "דורון",
  messageTimestamp: o.ts ?? now - 60,
  message: { imageMessage: { caption: o.caption ?? "" } },
});
const text = (id, body, o = {}) => ({ key: { remoteJid: GROUP, id, fromMe: o.fromMe ?? false, participant: "972500000002@s.whatsapp.net" }, pushName: "x", messageTimestamp: o.ts ?? now, message: { conversation: body } });
const dir = () => mkdtempSync(join(tmpdir(), "meals-wa-test-"));

test("WhatsApp messages become the worker's shape: phone number as sender (also behind @lid), kinds, wrappers; receipts and reactions are dropped", () => {
  assert.deepEqual(toMsg(img("A1", { caption: "תפריט" })), { id: "A1", fromMe: false, sender: "972500000001", senderName: "דורון", kind: "image", body: "תפריט", timestamp: now - 60 });
  assert.equal(toMsg(text("B1", "שלום")).kind, "text");
  assert.equal(toMsg({ key: { remoteJid: GROUP, id: "C1" }, messageTimestamp: 1, message: { ephemeralMessage: { message: { extendedTextMessage: { text: "נעלם" } } } } }).body, "נעלם");
  assert.equal(toMsg({ key: { remoteJid: GROUP, id: "D1" }, message: { protocolMessage: {} } }), null);
  assert.equal(toMsg({ key: { remoteJid: GROUP, id: "E1" }, message: { reactionMessage: {} } }), null);
  const mine = toMsg(text("F1", "x", { fromMe: true }));
  assert.equal(mine.fromMe, true);
  assert.equal(mine.sender, "");
  assert.equal(jidOf("972500000001@c.us"), "972500000001@s.whatsapp.net");
  assert.equal(jidOf("972500000001"), "972500000001@s.whatsapp.net");
  assert.equal(jidOf(GROUP), GROUP);
});

test("the store keeps the last messages per chat, once each, and survives a restart", async () => {
  const d = dir();
  const s = new Store(join(d, "store.json"));
  for (let i = 0; i < 100; i++) s.add(text(`T${i}`, `m${i}`, { ts: now - 1000 + i }));
  s.add(text("T99", "m99 edited", { ts: now - 901 }));
  assert.equal(s.last(GROUP, 500).length, 80);
  assert.equal(s.last(GROUP, 1)[0].msg.body, "m99 edited");
  await s.save();
  const again = new Store(join(d, "store.json"));
  await again.load();
  assert.equal(again.last(GROUP, 3).map((x) => x.msg.id).join(), "T97,T98,T99");
});

function fakeSock() {
  const sent = [];
  let n = 0;
  return {
    sent,
    sendMessage: async (jid, content) => {
      sent.push({ jid, content });
      const body = content.text ?? content.caption ?? "";
      return { key: { remoteJid: jid, id: `OUT${++n}`, fromMe: true }, messageTimestamp: now, message: content.text ? { conversation: body } : content.document ? { documentMessage: { caption: body } } : { imageMessage: { caption: body } } };
    },
  };
}

test("the worker's contract on top of WhatsApp: a send is found in the chat after sending; a retaken job already sent by the other device is not sent again", async () => {
  const d = dir();
  const store = new Store();
  const sock = fakeSock();
  const wa = makeWa({ sock, store, mediaDir: d, download: async () => Buffer.from("jpg") });
  const posted = [];
  const post = async (b) => (posted.push(b), {});
  await runJob({ id: "j1", kind: "send_text", chat: GROUP, text: "🤖 התפריט עלה", dryRun: false }, { wa, post });
  assert.equal(sock.sent.length, 1);
  assert.deepEqual(posted[0], { id: "j1", ok: true, waMessageId: "OUT1" });
  // the bots' computer sent it, then died; WhatsApp syncs it here as our own message. The job comes back with verify
  store.add({ key: { remoteJid: GROUP, id: "WEB9", fromMe: true }, messageTimestamp: now, message: { conversation: "🤖 הזמנה" } });
  await runJob({ id: "j2", kind: "send_text", chat: GROUP, text: "🤖 הזמנה", dryRun: false, verify: true }, { wa, post });
  assert.equal(sock.sent.length, 1, "not sent twice");
  assert.deepEqual(posted[1], { id: "j2", ok: true, waMessageId: "WEB9" });
  // a PDF goes as a document with its caption, an image as an image
  const pdf = join(d, "order.pdf");
  writeFileSync(pdf, "%PDF-1.4 x");
  await runJob({ id: "j3", kind: "send_file", chat: GROUP, text: "הזמנה", file: "/f", fileName: "order.pdf", dryRun: false }, { wa, post, download: async () => readFileSync(pdf) });
  assert.equal(sock.sent[1].content.mimetype, "application/pdf");
  assert.equal(sock.sent[1].content.caption, "הזמנה");
  // a test job never reaches WhatsApp
  await runJob({ id: "j4", kind: "send_text", chat: GROUP, text: "x", dryRun: true }, { wa, post });
  assert.equal(sock.sent.length, 2);
  await assert.rejects(() => wa(["mark-read", GROUP]), /mark-read/);
});

test("read: recent images are saved to disk for the upload; old images and our own are not downloaded; nothing while WhatsApp is down", async () => {
  const d = dir();
  const store = new Store();
  store.add(img("NEW"));
  store.add(img("OLD", { ts: now - 3 * 86_400 }));
  store.add(img("MINE", { key: { fromMe: true } }));
  let downloads = 0;
  const wa = makeWa({ sock: fakeSock(), store, mediaDir: d, download: async () => (downloads++, Buffer.from([0xff, 0xd8, 0xff])) });
  const out = await wa(["read", GROUP, "--n", "30"]);
  const by = Object.fromEntries(out.messages.map((m) => [m.id, m]));
  assert.equal(by.NEW.media_path, join(d, "NEW.jpg"));
  assert.ok(existsSync(by.NEW.media_path));
  assert.equal(by.OLD.media_path, undefined);
  assert.equal(by.MINE.media_path, undefined);
  assert.equal(downloads, 1);
  await wa(["read", GROUP]);
  assert.equal(downloads, 1, "kept on disk, not downloaded again");
  const down = makeWa({ sock: fakeSock(), store, mediaDir: d, download: async () => null, isConnected: () => false });
  assert.equal(await down(["read", GROUP]), null);
});

test("one copy per computer: a live holder keeps the lock, a dead one's lock is taken", async () => {
  const d = dir();
  const file = join(d, "worker.lock");
  assert.equal(await takeLock(file, 111, () => true), true);
  assert.equal(await takeLock(file, 222, () => true), false);
  assert.equal(await takeLock(file, 333, () => false), true);
  assert.equal(readFileSync(file, "utf8"), "333");
});

/** הספרייה המדומה: socket שאפשר להפעיל עליו אירועים */
function fakeBaileys() {
  const sockets = [];
  const handlers = () => {
    const h = {};
    return { h, ev: { on: (name, fn) => ((h[name] ??= []).push(fn)) } };
  };
  return {
    sockets,
    baileys: {
      default: (opts) => {
        const { h, ev } = handlers();
        const s = { opts, ev, emit: async (name, v) => Promise.all((h[name] ?? []).map((fn) => fn(v))), sendMessage: async () => null, updateMediaMessage: async () => {} };
        sockets.push(s);
        return s;
      },
      useMultiFileAuthState: async (folder) => (mkdirSync(folder, { recursive: true }), { state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
      DisconnectReason: { loggedOut: 401, restartRequired: 515, connectionReplaced: 440 },
      Browsers: { windows: (b) => ["Windows", b, "10"] },
      fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
      downloadMediaMessage: async () => Buffer.from("x"),
    },
  };
}

test("pairing: the QR goes to the site (never to the log), connected clears it, unlinking from the phone wipes the old link and starts a new QR", async () => {
  const d = dir();
  const authDir = join(d, "auth");
  const { baileys, sockets } = fakeBaileys();
  const reports = [];
  const lines = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a) => void lines.push(a.join(" "));
  console.error = (...a) => void lines.push(a.join(" "));
  try {
    const state = await connectWa({ baileys, authDir, store: new Store(), report: (s, qr) => reports.push([s, qr]), onSocket: () => {}, sleep: async () => {} });
    const s0 = sockets[0];
    // never "online" (the phone keeps its notifications), the library's log is quiet
    assert.equal(s0.opts.markOnlineOnConnect, false);
    assert.equal(s0.opts.logger, quietLogger);
    await s0.emit("connection.update", { qr: "2@SECRET-QR-REF,abc" });
    assert.equal(state(), "waiting_qr");
    await s0.emit("connection.update", { qr: "2@SECRET-QR-REF,def" });
    await s0.emit("connection.update", { connection: "open" });
    assert.equal(state(), "connected");
    assert.deepEqual(reports, [["waiting_qr", "2@SECRET-QR-REF,abc"], ["waiting_qr", "2@SECRET-QR-REF,def"], ["connected", ""]]);
    writeFileSync(join(authDir, "creds.json"), "{}");
    await s0.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    assert.equal(existsSync(join(authDir, "creds.json")), false, "the old link is wiped");
    assert.equal(sockets.length, 2, "a new connection for a new QR");
    assert.equal(reports.at(-1)[0], "logged_out");
    // after the scan WhatsApp asks for a restart (515): reconnects at once, stays one socket per connection
    await sockets[1].emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 515 } } } });
    assert.equal(sockets.length, 3);
  } finally {
    console.log = log;
    console.error = err;
  }
  assert.ok(!lines.join("\n").includes("SECRET-QR"), "the QR is never logged");
  // the library's own log: only the message line, never the objects (keys could be in them)
  const seen = [];
  console.log = (...a) => void seen.push(a.join(" "));
  try {
    quietLogger.warn({ creds: { noiseKey: "PRIVATE" } }, "something");
    quietLogger.info({ creds: "PRIVATE" }, "info");
  } finally {
    console.log = log;
  }
  assert.deepEqual(seen, ["[wa] something"]);
});

test("never mark-read, never read receipts: the client source has no readMessages / sendReceipt / presence calls", () => {
  const src = readFileSync(new URL("../../public/gold-host/whatsapp/whatsapp.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\.readMessages\(|sendReceipt|sendPresenceUpdate|chatModify/);
  assert.match(src, /markOnlineOnConnect: false/);
});

test("the site's newer version stops the module for the update, except one the agent rolled back from while it is held (audit 10.12.2026 #7)", () => {
  const agent = { MEALS_WA_AGENT: "1" };
  assert.equal(wantsUpdate("9.9.9", "1.3.0", agent, 1000), true);
  assert.equal(wantsUpdate("1.3.0", "1.3.0", agent, 1000), false);
  assert.equal(wantsUpdate("", "1.3.0", agent, 1000), false);
  assert.equal(wantsUpdate("9.9.9", "1.3.0", {}, 1000), false, "run by hand: never exits for an update");
  const held = { ...agent, GOLD_HOST_HELD: "9.9.9", GOLD_HOST_HELD_UNTIL: "5000" };
  assert.equal(wantsUpdate("9.9.9", "1.3.0", held, 1000), false, "held");
  assert.equal(wantsUpdate("9.9.9", "1.3.0", held, 6000), true, "the hold ended");
  assert.equal(wantsUpdate("9.9.10", "1.3.0", held, 1000), true, "a newer fix is not held");
});

test("audit #7: a rollback held in update-state.json is told to the site on the jobs poll, at most every 10 minutes, only while held", async () => {
  const { heldQuery, resetHeldTold, HELD_EVERY_MS } = await import("../../public/gold-host/whatsapp/whatsapp.mjs");
  const now = Date.parse("2026-12-14T08:00:00Z");
  const state = (until) => () => "﻿" + JSON.stringify({ held: { version: "1.3.1", until: new Date(until).toISOString(), why: "exited twice within 10 minutes" } });
  resetHeldTold();
  assert.equal(heldQuery("x", now, () => { throw new Error("ENOENT"); }), "", "no state file: nothing");
  assert.equal(heldQuery("x", now, state(now - 1)), "", "the hold is over: nothing");
  assert.equal(heldQuery("x", now, state(now + 3_600_000)), "&held=1.3.1&heldWhy=exited%20twice%20within%2010%20minutes");
  assert.equal(heldQuery("x", now + 60_000, state(now + 3_600_000)), "", "not again within 10 minutes");
  assert.match(heldQuery("x", now + HELD_EVERY_MS, state(now + 3_600_000)), /^&held=1\.3\.1/);
  resetHeldTold();
});
