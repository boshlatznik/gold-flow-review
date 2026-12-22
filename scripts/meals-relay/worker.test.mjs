// ה־worker של הוואטסאפ לאוטומציית הארוחות: לא שולח בבדיקה, מאמת כל שליחה בקריאה, לא שולח פעמיים, ולא נוגע ב־9230 / mark-read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { api, guard, main, normalize, round, runJob, runWa } from "./worker.mjs";

/** wa.py מדומה: זוכר מה "נשלח", ו־read מחזיר את זה */
function fakeWa({ sendFails = false, okFalseButSent = false } = {}) {
  const chat = [];
  const calls = [];
  const wa = async (args) => {
    calls.push(args);
    const [cmd] = args;
    if (cmd === "read") return chat.map((m) => ({ ...m }));
    if (cmd === "send" || cmd === "send-image") {
      const textFile = args[args.indexOf(cmd === "send" ? "--text-file" : "--caption-file") + 1];
      const body = readFileSync(textFile, "utf8");
      if (!sendFails) chat.push({ id: `m${chat.length + 1}`, from_me: true, type: cmd === "send" ? "chat" : "image", body });
      return { ok: okFalseButSent ? false : !sendFails };
    }
    return null;
  };
  return { wa, calls, chat };
}

test("dry run never calls send or send-image, and reports a simulated success", async () => {
  const f = fakeWa();
  const posted = [];
  await runJob({ id: "j1", kind: "send_text", chat: "g", text: "x", dryRun: true }, { wa: f.wa, post: async (b) => posted.push(b) });
  await runJob({ id: "j2", kind: "send_file", chat: "g", text: "x", dryRun: false, file: "/f" }, { wa: f.wa, post: async (b) => posted.push(b), forceDry: true });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(posted, [{ id: "j1", ok: true, waMessageId: "dry-run" }, { id: "j2", ok: true, waMessageId: "dry-run" }]);
});

test("a send is confirmed by reading the chat: ok:false from wa.py with the message there is a success; a message missing is a failure", async () => {
  const sent = fakeWa({ okFalseButSent: true });
  const posted = [];
  await runJob({ id: "j1", kind: "send_text", chat: "g", text: "🤖 הודעה אוטומטית מבוט הארוחות\nהתפריט עלה", dryRun: false }, { wa: sent.wa, post: async (b) => posted.push(b) });
  assert.deepEqual(posted.at(-1), { id: "j1", ok: true, waMessageId: "m1" });
  const lost = fakeWa({ sendFails: true });
  await runJob({ id: "j2", kind: "send_text", chat: "g", text: "y", dryRun: false }, { wa: lost.wa, post: async (b) => posted.push(b) });
  assert.equal(posted.at(-1).ok, false);
});

test("a job handed out again (verify) that is already in the chat is not sent twice", async () => {
  const f = fakeWa();
  f.chat.push({ id: "old", from_me: true, type: "chat", body: "hello" });
  const posted = [];
  await runJob({ id: "j", kind: "send_text", chat: "g", text: "hello", dryRun: false, verify: true }, { wa: f.wa, post: async (b) => posted.push(b) });
  assert.deepEqual(posted, [{ id: "j", ok: true, waMessageId: "old" }]);
  assert.equal(f.calls.filter((c) => c[0] === "send").length, 0);
});

test("a read posts the messages (no local paths) and uploads only the images the site asks for", async () => {
  const f = fakeWa();
  f.chat.push({ id: "p1", from_me: false, type: "image", sender: "972580000002", name: "דורון", timestamp: 1764144540, media_path: "/tmp/p1.jpg" }, { id: "t1", from_me: false, type: "chat", body: "בוקר טוב" });
  const posted = [];
  const uploads = [];
  await runJob(
    { id: "r", kind: "read", chat: "g" },
    { wa: f.wa, post: async (b) => (posted.push(b), { ok: true, wantMedia: ["p1"] }), upload: async (job, msg, bytes) => uploads.push([job, msg, bytes.length]), readFile: async () => Buffer.alloc(5) },
  );
  assert.equal(posted[0].messages.length, 2);
  assert.equal(posted[0].messages[0].kind, "image");
  assert.equal(posted[0].messages[0].fromMe, false);
  assert.ok(!("media" in posted[0].messages[0]), "the box's file paths stay on the box");
  assert.deepEqual(uploads, [["r", "p1", 5]]);
});

test("message fields are normalized from wa.py's names; 9230 and mark-read are refused", () => {
  const m = normalize({ msg_id: "x", from_me: true, author: "1", pushname: "n", type: "image", caption: "c", timestamp: 1700000000 });
  assert.deepEqual([m.id, m.fromMe, m.sender, m.senderName, m.kind, m.body, m.at], ["x", true, "1", "n", "image", "c", "2023-11-14T22:13:20.000Z"]);
  assert.throws(() => guard("python3 wa.py --cdp 127.0.0.1:9230"), /9230/);
  const src = readFileSync(new URL("./worker.mjs", import.meta.url), "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
  assert.doesNotMatch(src, /wa\(\[\s*"mark-read"|runWa\(\[\s*"mark-read"/, "the worker never calls mark-read");
  assert.doesNotMatch(src, /console\.(log|error)\([^;]*(\$\{TOKEN\}|[(,]\s*TOKEN\s*[,)])/, "the token value is never printed");
});

// ───────────── תקלה 29–30.11: ה־worker נפל ולא חזר ─────────────

test("every call to the site has a time limit: a hung connection ends in an error, not in a loop that waits forever", async (t) => {
  const hung = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  // AbortSignal.timeout לא מחזיק את התהליך; חיבור אמיתי כן. כאן מחזיקים אותו בעצמנו
  const keep = setInterval(() => {}, 20);
  t.after(() => clearInterval(keep));
  const t0 = Date.now();
  await assert.rejects(api("/api/meals-relay/jobs", {}, hung, 50), /abort|timeout/i);
  assert.ok(Date.now() - t0 < 2000);
  // סבב שהפנייה בו נתקעה נגמר בשגיאה, והלולאה ממשיכה לסבב הבא
  let rounds = 0;
  await main({ once: true, roundFn: async () => (rounds++, round({ api: (p) => api(p, {}, hung, 50) })), checkEvery: 10 });
  assert.equal(rounds, 1);
});

test("wa.py that never exits, or leaves a child holding the output open, is killed and the call settles", async () => {
  const t0 = Date.now();
  const out = await runWa(["read"], `${process.execPath} -e setInterval(()=>{},1000)`, 200);
  assert.equal(out, null);
  assert.ok(Date.now() - t0 < 8000, `settled after ${Date.now() - t0} ms`);
  // נכד שמחזיק את ה־stdout פתוח אחרי שהאב יצא
  const t1 = Date.now();
  const grand = `${process.execPath} -e require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});console.log('{}')`;
  assert.deepEqual(await runWa(["read"], grand, 300), {});
  assert.ok(Date.now() - t1 < 8000, `settled after ${Date.now() - t1} ms`);
});

test("a round stuck past the limit exits with a non-zero code, so the supervisor restarts the worker", async () => {
  const codes = [];
  let clock = 0;
  let release;
  const stuck = new Promise((r) => (release = r));
  const run = main({ once: true, roundFn: () => stuck, now: () => clock, stuckMs: 1000, checkEvery: 5, exit: (c) => (codes.push(c), release()) });
  clock = 2000;
  await run;
  assert.deepEqual(codes, [2]);
});

test("the worker leaves the process on an unhandled rejection or exception instead of running half-alive", () => {
  const src = readFileSync(new URL("../../public/gold-host/whatsapp/worker.mjs", import.meta.url), "utf8");
  assert.match(src, /process\.on\("unhandledRejection"[\s\S]*?process\.exit\(1\)/);
  assert.match(src, /process\.on\("uncaughtException"[\s\S]*?process\.exit\(1\)/);
});
