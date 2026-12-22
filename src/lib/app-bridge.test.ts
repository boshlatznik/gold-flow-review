// The one app's bridge, protocol 1 (docs/specs/one-app-bridge.md): the page side with a fake shell.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BridgeError, call, enqueue, errorCode, inApp, on, parseJson, resetBridgeForTests } from "./app-bridge.ts";
import { APP_OFF, appConfig, appHome, appLang } from "./mes/rules/app-config.ts";

type Sent = { id: string; method: string; args: unknown };
function fakeShell(protocol = "1") {
  const sent: Sent[] = [];
  const w = globalThis as unknown as Record<string, unknown>;
  w.window = w;
  w.GoldApp = { protocol: () => protocol, call: (id: string, method: string, argsJson: string) => sent.push({ id, method, args: JSON.parse(argsJson) }) };
  const reply = (id: string, body: unknown) => (w.__goldApp as (i: string, t: string) => void)(id, JSON.stringify(body));
  const event = (name: string, data: unknown) => (w.__goldAppEvent as (n: string, t: string) => void)(name, JSON.stringify(data));
  return { sent, reply, event };
}
function noShell() {
  const w = globalThis as unknown as Record<string, unknown>;
  delete w.GoldApp;
  w.window = w;
}

test("outside the app: inApp is false and call rejects with not_supported", async () => {
  resetBridgeForTests();
  noShell();
  assert.equal(inApp(), false);
  await assert.rejects(call("app.info"), (e: unknown) => e instanceof BridgeError && e.code === "not_supported");
});

test("a shell of another protocol is not used", () => {
  resetBridgeForTests();
  fakeShell("2");
  assert.equal(inApp(), false);
});

test("a call goes out once with its args, and the reply resolves it", async () => {
  resetBridgeForTests();
  const s = fakeShell();
  const p = call("scan.start", { kinds: ["code128"], continuous: true, title: "העמסה" });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.method, "scan.start");
  assert.deepEqual(s.sent[0]!.args, { kinds: ["code128"], continuous: true, title: "העמסה" });
  s.reply(s.sent[0]!.id, { ok: true, result: { session: "s1" } });
  assert.deepEqual(await p, { session: "s1" });
});

test("an error reply rejects with its code; an unknown code reads as internal", async () => {
  resetBridgeForTests();
  const s = fakeShell();
  const a = call("photo", { max: 1 });
  const b = call("location", {});
  s.reply(s.sent[0]!.id, { ok: false, error: { code: "cancelled" } });
  s.reply(s.sent[1]!.id, { ok: false, error: { code: "weird", message: "x" } });
  await assert.rejects(a, (e: unknown) => e instanceof BridgeError && e.code === "cancelled");
  await assert.rejects(b, (e: unknown) => e instanceof BridgeError && e.code === "internal" && e.message === "x");
  assert.equal(errorCode("permission_denied"), "permission_denied");
});

test("a reply to an unknown id and a broken reply do not throw", () => {
  resetBridgeForTests();
  const s = fakeShell();
  void call("app.info").catch(() => {});
  s.reply("nope", { ok: true });
  ((globalThis as unknown as Record<string, unknown>).__goldApp as (i: string, t: string) => void)(s.sent[0]!.id, "{not json");
  assert.deepEqual(parseJson("{bad"), {});
});

test("events reach their listeners until unsubscribed", () => {
  resetBridgeForTests();
  const s = fakeShell();
  const got: string[] = [];
  const off = on("scan.result", (d) => got.push(d.text));
  s.event("scan.result", { session: "s1", text: "1003381/6/1", format: "code128", at: "t" });
  off();
  s.event("scan.result", { session: "s1", text: "again", format: "code128", at: "t" });
  assert.deepEqual(got, ["1003381/6/1"]);
});

test("enqueue in the app goes to the shell queue, not the network", async () => {
  resetBridgeForTests();
  const s = fakeShell();
  const p = enqueue({ action: "truck.load", body: { code: "1003377/2" }, label: "משטח" });
  assert.equal(s.sent[0]!.method, "queue.enqueue");
  s.reply(s.sent[0]!.id, { ok: true, result: { clientId: "u1" } });
  assert.deepEqual(await p, { clientId: "u1" });
});

test("config: off says only newApp false; a user gets the home of the first role; a truck phone gets no home", () => {
  assert.deepEqual(appConfig({ newApp: false, mode: "user", roles: ["owner"] }), APP_OFF);
  const u = appConfig({ newApp: true, mode: "user", roles: ["warehouse"], lang: "th" });
  assert.ok(u.newApp);
  if (u.newApp) {
    assert.equal(u.home, "/m/warehouse");
    assert.equal(u.lang, "th");
    assert.equal(u.push, null);
    assert.equal(u.minProtocol, 1);
    assert.equal(u.channel, "stable");
  }
  const t = appConfig({ newApp: true, mode: "truck", roles: ["owner"] });
  if (t.newApp) {
    assert.equal(t.home, null);
    assert.deepEqual(t.roles, []);
  }
  assert.equal(appHome(["owner", "warehouse"]), "/m");
  assert.equal(appHome([]), "/");
  assert.equal(appLang("xx"), "he");
});
