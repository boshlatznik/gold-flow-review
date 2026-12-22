// שער הסוכנים (CTO 25.11.2026): המחשבים במפעל מורידים את הסקריפטים מהאתר לבד, ולכן מיזוג = התקנה. scripts/agent-gate.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { agentGate, APPROVAL_LABEL, HASH_PARTS, hashPartsIn, hasTomsQuote, isHashPartFile, VERSIONED, versionIn } from "./agent-gate.mjs";
import { classOfFile } from "./ci-classify.mjs";

const SYNC = "public/hashavshevet/hash-sync.ps1";
const script = (version, body = "Write-Host 1") => `param()\n$AgentVersion = "${version}"\n${body}\n`;
const reader = (files) => (file) => files[file] ?? { before: null, after: null };

test("a PR with no agent file passes with no label", () => {
  const out = agentGate({ changed: ["src/lib/mes/hashavshevet.ts", "_test/db/hash-fit.test.ts", "README.md"], labels: [], read: reader({}) });
  assert.deepEqual(out, { agentFiles: [], problems: [] });
});

test("an agent file without the label is held, and the message says the merge is the installation", () => {
  const out = agentGate({ changed: [SYNC, "src/x.ts"], labels: ["hotfix"], read: reader({ [SYNC]: { before: script("1"), after: script("2", "Write-Host 2") } }) });
  assert.deepEqual(out.agentFiles, [SYNC]);
  assert.equal(out.problems.length, 1);
  assert.match(out.problems[0], new RegExp(APPROVAL_LABEL));
  assert.match(out.problems[0], /merge is the installation/);
});

test("the label alone is not enough: a changed script with the same version is held (#208 changed hash-sync.ps1 with no bump)", () => {
  const out = agentGate({ changed: [SYNC], labels: [APPROVAL_LABEL], read: reader({ [SYNC]: { before: script("2026.11.25.2"), after: script("2026.11.25.2", "Mirror-Prm") } }) });
  assert.equal(out.problems.length, 1);
  assert.match(out.problems[0], /version is still 2026\.11\.25\.2/);
});

test("the label and a raised version open the gate; the label is read in any letter case", () => {
  const read = reader({ [SYNC]: { before: script("2026.11.25.2"), after: script("2026.11.25.3", "Mirror-Prm") } });
  assert.deepEqual(agentGate({ changed: [SYNC], labels: [APPROVAL_LABEL], read }).problems, []);
  assert.deepEqual(agentGate({ changed: [SYNC], labels: ["Agent-Approved"], read }).problems, []);
});

test("a script that lost its version line is held; a new script, a removed one and an agent file with no version need only the label", () => {
  const lost = agentGate({ changed: [SYNC], labels: [APPROVAL_LABEL], read: reader({ [SYNC]: { before: script("1"), after: "param()\nWrite-Host 1\n" } }) });
  assert.match(lost.problems[0], /version line is gone/);
  const read = reader({ [SYNC]: { before: null, after: script("1") }, "public/hashavshevet/hash-query.ps1": { before: '$Version = "1.15.0"\n', after: null } });
  const changed = [SYNC, "public/hashavshevet/hash-query.ps1", "public/hashavshevet/gil-import.vbs", "public/supplier-connector/GoldFlowConnector.exe"];
  assert.deepEqual(agentGate({ changed, labels: [APPROVAL_LABEL], read }).problems, []);
  assert.equal(agentGate({ changed, labels: [], read }).problems.length, 1);
});

test("every versioned script in the repository still carries the version line the gate reads", () => {
  for (const file of Object.keys(VERSIONED)) assert.ok(versionIn(file, readFileSync(file, "utf8")), file);
});

test("ci.yml runs the gate on every PR, on a label change too, and the required check waits for it", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /node scripts\/agent-gate\.mjs/);
  const types = /types: \[([^\]]*)\]/.exec(ci)?.[1].split(",").map((t) => t.trim()) ?? [];
  for (const t of ["opened", "synchronize", "reopened", "labeled", "unlabeled"]) assert.ok(types.includes(t), `pull_request type ${t}`);
  // a step of select (code review 13.12), continue-on-error, and the required check fails on its outcome
  assert.match(ci, /id: agent\n\s+continue-on-error: true/);
  assert.match(ci, /agent: \$\{\{ steps\.agent\.outcome \}\}/);
  assert.match(ci, /AGENT: \$\{\{ needs\.select\.outputs\.agent \}\}/);
  assert.match(ci, /if \(process\.env\.AGENT !== "success"\) bad\.push/);
});

test("public/gold-host is one piece (30.11, the GOLD-SERVER host): a change to any of its files must raise version.mjs", () => {
  const MJS = "public/gold-host/version.mjs";
  const mjs = (v) => `#!/usr/bin/env node\nexport const VERSION = "${v}";\n`;
  assert.equal(classOfFile("public/gold-host/whatsapp/worker.mjs").cls, "agent");
  assert.equal(classOfFile("public/gold-host/install-gold-host.ps1").cls, "agent");
  const same = agentGate({ changed: ["public/gold-host/whatsapp/worker.mjs"], labels: [APPROVAL_LABEL], read: reader({ [MJS]: { before: mjs("1.0.0"), after: mjs("1.0.0") } }) });
  assert.match(same.problems.join("\n"), /installed as one piece/);
  assert.deepEqual(agentGate({ changed: ["public/gold-host/README.md"], labels: [APPROVAL_LABEL], read: reader({ [MJS]: { before: mjs("1.0.0"), after: mjs("1.0.0") } }) }).problems, []);
  const raised = agentGate({ changed: ["public/gold-host/whatsapp/worker.mjs", MJS], labels: [APPROVAL_LABEL], read: reader({ [MJS]: { before: mjs("1.0.0"), after: mjs("1.0.1") } }) });
  assert.deepEqual(raised.problems, []);
  // the first time the folder appears: nothing to compare
  assert.deepEqual(agentGate({ changed: ["public/gold-host/whatsapp/worker.mjs", MJS], labels: [APPROVAL_LABEL], read: reader({ [MJS]: { before: null, after: mjs("1.0.0") } }) }).problems, []);
});

test("gold-flow-server is one piece with gold-flow-server/version.json: any change raises it (spec §7, stage 1)", () => {
  const VJ = "gold-flow-server/version.json";
  const vj = (v) => `{\n  "version": "${v}"\n}\n`;
  assert.equal(classOfFile("gold-flow-server/host/src/JobObject.cs").cls, "agent");
  assert.equal(classOfFile("gold-flow-server/app/src/core.mjs").cls, "agent");
  assert.equal(versionIn(VJ, vj("0.1.0")), "0.1.0");
  const same = agentGate({ changed: ["gold-flow-server/app/src/core.mjs"], labels: [], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.0") } }) });
  assert.match(same.problems.join("\n"), /gold-flow-server\/version\.json still says 0\.1\.0/);
  const lost = agentGate({ changed: ["gold-flow-server/app/src/core.mjs", VJ], labels: [], read: reader({ [VJ]: { before: vj("0.1.0"), after: "{}\n" } }) });
  assert.match(lost.problems.join("\n"), /version line is gone/);
  // a README in the folder is read by people: no version needed
  assert.deepEqual(agentGate({ changed: ["gold-flow-server/README.md"], labels: [], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.0") } }) }).problems, []);
});

test("before a release workflow exists nothing fetches gold-flow-server, so a raised version opens the gate without the label", () => {
  const VJ = "gold-flow-server/version.json";
  const read = reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.2.0") } });
  function vj(v) {
    return `{ "version": "${v}" }\n`;
  }
  const out = agentGate({ changed: ["gold-flow-server/host/src/StatusPipe.cs", VJ], labels: [], read });
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.dormant, ["gold-flow-server/host/src/StatusPipe.cs", VJ]);
  // the first PR (stage 1): the folder and its version are new
  assert.deepEqual(agentGate({ changed: ["gold-flow-server/app/build.mjs", VJ], labels: [], read: reader({ [VJ]: { before: null, after: vj("0.1.0") } }) }).problems, []);
  // another agent file in the same PR still needs the label
  const mixed = agentGate({ changed: ["gold-flow-server/app/build.mjs", VJ, "public/print-agent/netiv-print-agent.ps1"], labels: [], read });
  assert.equal(mixed.problems.length, 1);
  assert.match(mixed.problems[0], /netiv-print-agent\.ps1\)/);
  assert.doesNotMatch(mixed.problems[0], /gold-flow-server/);
});

test("once server-release.yml exists (on the base or in the PR), a gold-flow-server change needs the label, the owner's quoted yes and a raised version", () => {
  const VJ = "gold-flow-server/version.json";
  const REL = ".github/workflows/server-release.yml";
  const vj = (v) => `{ "version": "${v}" }\n`;
  assert.equal(classOfFile(REL).cls, "agent", "adding the release workflow is itself an agent change");
  const files = (relBefore, relAfter, v0 = "0.4.0", v1 = "0.5.0") => reader({ [VJ]: { before: vj(v0), after: vj(v1) }, [REL]: { before: relBefore, after: relAfter } });
  const changed = ["gold-flow-server/app/src/core.mjs", VJ];
  const quote = "the owner's yes:\n> כן, להעלות את 0.5.0 לשרתים\n";
  for (const [label, read] of [["on the base", files("on: push", "on: push")], ["added by this PR", files(null, "on: push")]]) {
    const held = agentGate({ changed, labels: [], read, body: "" });
    assert.equal(held.problems.length, 2, label);
    assert.match(held.problems[0], /agent-approved/, label);
    assert.match(held.problems[1], /quote the owner's yes/, label);
    assert.deepEqual(held.dormant, [], label);
    assert.match(agentGate({ changed, labels: [APPROVAL_LABEL], read, body: "approved" }).problems.join("\n"), /quote the owner's yes/, `${label}: the label alone`);
    assert.match(agentGate({ changed, labels: [], read, body: quote }).problems.join("\n"), /agent-approved/, `${label}: the quote alone`);
    assert.deepEqual(agentGate({ changed, labels: [APPROVAL_LABEL], read, body: quote }).problems, [], `${label}: label + quote + version`);
  }
  const noBump = agentGate({ changed: ["gold-flow-server/app/src/core.mjs"], labels: [APPROVAL_LABEL], read: files("on: push", "on: push", "0.5.0", "0.5.0"), body: quote });
  assert.match(noBump.problems.join("\n"), /still says 0\.5\.0/);
  // the release workflow alone, added: the label is needed (it is what publishes)
  assert.match(agentGate({ changed: [REL], labels: [], read: files(null, "on: push") }).problems[0], /server-release\.yml/);
});

test("the owner's quote: a markdown quote line in a body that names him", () => {
  assert.equal(hasTomsQuote("the owner 1.12:\n> כן"), true);
  assert.equal(hasTomsQuote("הבעלים אישר:\n  > yes, go"), true);
  assert.equal(hasTomsQuote("> yes"), false, "a quote of nobody");
  assert.equal(hasTomsQuote("the owner said yes"), false, "no quote");
  assert.equal(hasTomsQuote(null), false);
  assert.equal(hasTomsQuote(">\nTom"), false, "an empty quote");
});

test("a Hashavshevet part of GOLD FLOW Server needs its own line: Hashavshevet part: <name> — the owner's yes: \"…\" (spec §7, stage 13)", () => {
  const VJ = "gold-flow-server/version.json";
  const REL = ".github/workflows/server-release.yml";
  const vj = (v) => `{ "version": "${v}" }\n`;
  const read = reader({ [VJ]: { before: vj("0.8.0"), after: vj("0.9.0") }, [REL]: { before: "on: push", after: "on: push" } });
  for (const f of [
    "gold-flow-server/app/src/modules/erp-hashavshevet.mjs",
    "gold-flow-server/app/src/erp-hashavshevet/discover.mjs",
    "gold-flow-server/app/modules/erp-hashavshevet/x.mjs",
    "gold-flow-server/host/src/Erp/ErpProbe.cs",
    "gold-flow-server/host/ErpService.cs",
    "gold-flow-server/host/tests/ErpTests.cs",
  ])
    assert.equal(isHashPartFile(f), true, f);
  for (const f of ["gold-flow-server/host/src/StatusPipe.cs", "gold-flow-server/app/src/modules/whatsapp.mjs", "gold-flow-server/app/src/modules/erp-hashavshevet-notes.md", "gold-flow-server/host/src/Setup/Errors.cs", "public/hashavshevet/hash-scan.ps1"])
    assert.equal(isHashPartFile(f), false, f);
  const changed = ["gold-flow-server/host/src/Erp/ErpProbe.cs", VJ];
  const quote = "the owner 7.12:\n> כן\n";
  const held = agentGate({ changed, labels: [APPROVAL_LABEL], read, body: quote });
  assert.equal(held.problems.length, 1, "the label and the quote are not enough");
  assert.match(held.problems[0], /Hashavshevet part: <discovery \| queries/);
  assert.match(held.problems[0], /ErpProbe\.cs/);
  const ok = `${quote}\nHashavshevet part: discovery — the owner's yes: "כן"\n`;
  assert.deepEqual(agentGate({ changed, labels: [APPROVAL_LABEL], read, body: ok }).problems, [], "the label, the quote and the part's line");
  assert.deepEqual(agentGate({ changed, labels: [APPROVAL_LABEL], read, body: `${quote}- Hashavshevet part: Discovery -- the owner’s yes: “כן, רק קריאה”` }).problems, [], "a list item, other dashes and quotes");
  for (const [bad, why] of [
    ['Hashavshevet part: writer — the owner\'s yes: "כן"', "not a known part"],
    ["Hashavshevet part: discovery — the owner's yes: \"\"", "an empty quote"],
    ["Hashavshevet part: discovery — the owner's yes: כן", "no quote marks"],
    ['Hashavshevet part discovery the owner\'s yes "כן"', "not the line's shape"],
  ]) {
    const r = agentGate({ changed, labels: [APPROVAL_LABEL], read, body: `${quote}${bad}` });
    assert.equal(r.problems.length, 1, why);
    assert.match(r.problems[0], /Hashavshevet part/, why);
  }
  // not a Hashavshevet file: no part line needed
  assert.deepEqual(agentGate({ changed: ["gold-flow-server/host/src/StatusPipe.cs", VJ], labels: [APPROVAL_LABEL], read, body: quote }).problems, []);
  // the line is asked for even before anything fetches the folder (a dormant change is still a Hashavshevet part)
  const dormant = agentGate({ changed, labels: [], read: reader({ [VJ]: { before: vj("0.8.0"), after: vj("0.9.0") } }), body: "" });
  assert.equal(dormant.problems.length, 1);
  assert.match(dormant.problems[0], /Hashavshevet part/);
  assert.deepEqual(HASH_PARTS, ["discovery", "queries", "accounts", "backups", "writer-shadow", "writer-live"], "stages 13 to 17 and the customer accounts, each its own part");
  assert.deepEqual(hashPartsIn("Hashavshevet part: queries — the owner's yes: \"yes\"\nHashavshevet part: backups — the owner's yes: \"yes\""), [{ part: "queries", quote: "yes" }, { part: "backups", quote: "yes" }]);
});

test("attendance-kiosk (the XP exe and kiosk.html) is held like an agent: the owner's quoted yes, the label, and one version in attendance-kiosk/version.json", () => {
  const VJ = "attendance-kiosk/version.json";
  const vj = (v) => `{\n  "version": "${v}"\n}\n`;
  const body = `the owner's yes:\n> כן, מתקינים את ה־QR בכניסה`;
  for (const f of ["attendance-kiosk/src/Program.cs", "attendance-kiosk/kiosk.html", "public/attendance-kiosk/GoldFlowKiosk.exe", "public/attendance-kiosk/kiosk.html"])
    assert.equal(classOfFile(f).cls, "agent", f);
  assert.equal(versionIn(VJ, vj("0.1.0")), "0.1.0");
  // the first PR: the folder is new, so there is no version to compare; the label and the quote are still needed
  const first = agentGate({ changed: ["attendance-kiosk/src/Program.cs", VJ, "public/attendance-kiosk/GoldFlowKiosk.exe"], labels: [], read: reader({ [VJ]: { before: null, after: vj("0.1.0") } }), body: "no yes yet" });
  assert.equal(first.problems.length, 2);
  assert.match(first.problems.join("\n"), /agent-approved/);
  assert.match(first.problems.join("\n"), /quote the owner's yes/);
  // with the label and the owner's quote, a first PR is open
  assert.deepEqual(agentGate({ changed: ["attendance-kiosk/src/Program.cs", VJ], labels: [APPROVAL_LABEL], read: reader({ [VJ]: { before: null, after: vj("0.1.0") } }), body }).problems, []);
  // a later change to the source, or to the exe the site serves, must raise the version
  for (const changed of [["attendance-kiosk/src/Program.cs"], ["public/attendance-kiosk/GoldFlowKiosk.exe", "public/attendance-kiosk/manifest.json"], ["attendance-kiosk/kiosk.html"]]) {
    const same = agentGate({ changed, labels: [APPROVAL_LABEL], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.0") } }), body });
    assert.match(same.problems.join("\n"), /attendance-kiosk\/version\.json still says 0\.1\.0/, changed.join(","));
    const raised = agentGate({ changed: [...changed, VJ], labels: [APPROVAL_LABEL], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.1") } }), body });
    assert.deepEqual(raised.problems, [], changed.join(","));
  }
  // the label alone is not enough, and a README is read by people
  assert.match(agentGate({ changed: ["attendance-kiosk/src/Program.cs", VJ], labels: [APPROVAL_LABEL], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.1") } }), body: "" }).problems.join("\n"), /quote the owner's yes/);
  assert.deepEqual(agentGate({ changed: ["attendance-kiosk/README.md"], labels: [APPROVAL_LABEL], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.0") } }), body }).problems, []);
  // the folder is not dormant: no release workflow decides it, the label is always needed
  assert.deepEqual(agentGate({ changed: ["attendance-kiosk/src/Program.cs", VJ], labels: [], read: reader({ [VJ]: { before: vj("0.1.0"), after: vj("0.1.1") } }), body }).dormant, []);
});
