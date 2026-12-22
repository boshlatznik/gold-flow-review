// server-release.yml puts the Windows package beside each release for the site's download card (the owner 2.12.2026: "שים את התוכנה
// להורדה שתהיה באתר"). Held here: built and signed only in the release run (main, after the approval and key checks and the install
// test), by scripts/server-msix-sign.ps1 with a certificate made there whose private key is deleted in the same script and never
// exported; timestamped; the same script runs in ci.yml's Windows job on every server change; uploaded beside the manifest under the
// names the card reads, never overwritten, before the release is recorded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const noComments = (text, mark) => text.split("\n").filter((l) => !l.trim().startsWith(mark)).join("\n");
const code = noComments(readFileSync(".github/workflows/server-release.yml", "utf8"), "#");
const ci = noComments(readFileSync(".github/workflows/ci.yml", "utf8"), "#");
const sign = noComments(readFileSync("scripts/server-msix-sign.ps1", "utf8"), "#");
const rules = readFileSync("src/lib/mes/rules/gold-server-release.ts", "utf8");

test("the names are the card's (installerUrls)", () => {
  assert.match(rules, /INSTALLER_MSIX = "GoldFlowServer\.msix"/);
  assert.match(rules, /INSTALLER_CER = "GoldFlowServer\.cer"/);
  assert.match(sign, /\$signed = Join-Path \$OutDir "GoldFlowServer\.msix"/);
  assert.match(sign, /\$cerFile = Join-Path \$OutDir "GoldFlowServer\.cer"/);
});

test("the package is made after the approval, the key check and the install test, and before signing and publishing", () => {
  const at = (s) => code.indexOf(s);
  const order = [
    at("release/approved.mjs"),
    at("readPublicKey"),
    at("ci-install-test.ps1"),
    at('./scripts/server-msix-sign.ps1 -Msix $msix -Subject "CN=GOLD FLOW Server"'),
    at("release/make.mjs"),
    at("allowOverwrite: false, contentType: type"),
    at('node gold-flow-server/release/publish.mjs "out/$version"'),
  ];
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), `in order: ${order}`);
  assert.match(code, /-Out \$msix -Publisher "CN=GOLD FLOW Server"/, "the package's publisher is the certificate's subject");
  assert.doesNotMatch(code, /pull_request/, "never from a PR build");
});

test("signed with a certificate made for it, whose private key is deleted in the same script and never leaves it", () => {
  assert.match(sign, /New-SelfSignedCertificate -Type Custom -Subject \$Subject/);
  assert.match(sign, /-KeyExportPolicy NonExportable/);
  assert.match(sign, /2\.5\.29\.37=\{text\}1\.3\.6\.1\.5\.5\.7\.3\.3/, "code signing only");
  assert.match(sign, /"2\.5\.29\.19=\{text\}"/, "not a CA");
  assert.match(sign, /\} finally \{\s*Remove-Item -Path "Cert:\\CurrentUser\\My\\\$\(\$cert\.Thumbprint\)" -DeleteKey -ErrorAction Stop/, "the key is deleted even when signing fails");
  assert.match(sign, /throw "the signing key is still here"/);
  assert.match(sign, /HasPrivateKey\) \{ throw/, "the .cer is the public half only");
  assert.match(sign, /\/tr http:\/\/timestamp\.digicert\.com \/td SHA256/, "timestamped");
  assert.match(sign, /AppxSignature\.p7x/, "the package carries the signature");
  for (const text of [code, ci, sign]) {
    assert.doesNotMatch(text, /Export-PfxCertificate|\.pfx|secrets\.[A-Z_]*CERT/i, "no key file, no stored signing certificate");
  }
  assert.doesNotMatch(sign, /LocalMachine|Import-Certificate/, "the runner itself is not told to trust it");
});

test("ci.yml runs the same signing on every server change, and uploads nothing", () => {
  const job = ci.slice(ci.indexOf("\n  server-host:"), ci.indexOf("\n  checks:"));
  assert.match(job, /\.\/scripts\/server-msix-sign\.ps1 -Msix "\$env:RUNNER_TEMP\/GoldFlowServer\.msix"/);
  assert.ok(job.indexOf("server-msix-sign.ps1") > job.indexOf("ci-install-test.ps1"), "after the install test");
  assert.doesNotMatch(job, /BLOB_READ_WRITE_TOKEN|upload-artifact/);
});

test("uploaded beside the manifest in the release environment, never overwritten, before the release is recorded", () => {
  const publish = code.slice(code.indexOf("\n  publish:"));
  assert.match(publish, /environment: server-release/);
  assert.match(publish, /name: server-installer/);
  assert.match(publish, /\["GoldFlowServer\.msix", "application\/msix"\], \["GoldFlowServer\.cer", "application\/pkix-cert"\]/);
  assert.match(publish, /const path = `server-releases\/\$\{v\}\/\$\{name\}`;/);
  assert.match(publish, /await put\(path, bytes,/);
  assert.match(publish, /addRandomSuffix: false, allowOverwrite: false/);
});

test("a refused signature stops the publish job before anything is uploaded (bash with pipefail, so the tee doesn't hide it)", () => {
  const publish = code.slice(code.indexOf("\n  publish:"));
  assert.match(publish, /defaults:\s*\n\s*run:\s*\n\s*shell: bash\s*\n/);
  assert.ok(publish.indexOf("make.mjs dist out | tee") < publish.indexOf("await put(path"));
});

test("a re-run of the same release keeps the package already uploaded when its sha256 matches, and stops on other bytes", () => {
  const publish = code.slice(code.indexOf("\n  publish:"));
  const at = (t) => { const i = publish.indexOf(t); assert.ok(i >= 0, t); return i; };
  assert.ok(at("await head(path)") < at("await put(path"));
  assert.match(publish, /sha\(Buffer\.from\(await res\.arrayBuffer\(\)\)\) !== sha\(bytes\)\) throw new Error/);
  assert.match(publish, /continue;/);
  assert.ok(at("await put(path") < at("node gold-flow-server/release/publish.mjs"));
});
