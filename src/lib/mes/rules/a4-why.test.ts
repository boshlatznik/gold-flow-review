import { test } from "node:test";
import assert from "node:assert/strict";
import { a4Reason, type A4Agent } from "./a4-why.ts";

const gold: A4Agent = { name: "מחשב הדפסה", computer: "GOLD-SERVER", online: false, seen: "16.12 07:59", targets: ["win:M402n_glue", "win:M402n"] };
const nuc: A4Agent = { name: "NUC", computer: "TOMS_NUC", online: true, seen: "16.12 08:09", targets: ["win:NPIAE2915 (HP LaserJet M402n)"] };

test("16.12: the computer that has the printer is off — name it, since when, and what to do", () => {
  const why = a4Reason("win:M402n_glue", "הדבקה", [gold, nuc]);
  assert.match(why, /GOLD-SERVER/);
  assert.match(why, /07:59/);
  assert.match(why, /מה לעשות/);
  assert.doesNotMatch(why, /לא מותקנת או כבויה/);
});

test("an online computer sees it: can print", () => {
  assert.equal(a4Reason("win:M402n_glue", "", [{ ...gold, online: true }, nuc]), "");
  assert.equal(a4Reason("win:m402N_GLUE", "", [{ ...gold, online: true }]), "");
});

test("no computer online at all", () => {
  assert.match(a4Reason("win:X", "", [{ ...nuc, online: false }]), /אין מחשב הדפסה מחובר.*מה לעשות/);
});

test("online computers, none ever saw it: list them and say what to do", () => {
  const why = a4Reason("win:Unknown", "", [nuc]);
  assert.match(why, /TOMS_NUC/);
  assert.match(why, /מה לעשות/);
});

test("marked off, or an IP address", () => {
  assert.match(a4Reason("win:M402n", "כבויה", [nuc]), /ככבויה/);
  assert.match(a4Reason("10.20.30.5", "", [nuc]), /win:/);
});

// 17.12.2026: the old agent was silent all night, the server software waited as backup, and the site refused to make the job
test("17.12: a live plant server whose print module runs and whose service sees the queue counts as a print computer", async () => {
  const { serverA4Agent } = await import("./a4-why.ts");
  const status = (state: string) => ({
    modules: { print: { state } },
    discovery: { printers: { local: [{ name: "M402n_glue" }, { name: "Lexmark Universal Fax", seenOnlyBy: "GOLD-SERVER\\dana" }] } },
  });
  const main = serverA4Agent({ name: "חשבשבת", computer: "MAIN_SERVER", status: status("backup"), fresh: true, seen: "17.12 07:36" });
  assert.equal(main.online, true);
  assert.deepEqual(main.targets, ["win:M402n_glue"], "a queue seen only in a user's profile is not the service's");
  assert.equal(a4Reason("win:M402n_glue", "הדבקה", [gold, main]), "", "the old agent is off, the server prints");
  assert.match(a4Reason("win:M402n", "", [gold, main]), /GOLD-SERVER/, "a queue the server doesn't have still names the old agent");
  assert.equal(serverA4Agent({ name: "x", computer: "X", status: status("backup"), fresh: false, seen: "" }).online, false, "no fresh hello");
  for (const s of ["error", "starting", "off", ""]) assert.equal(serverA4Agent({ name: "x", computer: "X", status: status(s), fresh: true, seen: "" }).online, false, s);
  assert.deepEqual(serverA4Agent({ name: "x", computer: "X", status: null, fresh: true, seen: "" }), { name: "x", computer: "X", online: false, seen: "", targets: [] });
});
