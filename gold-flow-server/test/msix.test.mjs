// The MSIX package for the Microsoft Store (the owner 1.12): what the manifest asks of Windows and the Store, and what the build and the CI
// install test may and may not do. The Windows job (ci.yml server-install) builds, installs and uninstalls the real package.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const text = (p) => readFileSync(join(root, p), "utf8");
const manifest = text("installer/AppxManifest.xml");
const build = text("installer/build-msix.ps1");
const ci = text("installer/ci-install-test.ps1");
const store = text("installer/STORE.md");

const capabilities = [...manifest.matchAll(/<rescap:Capability Name="([^"]+)"/g)].map((m) => m[1]);
const services = [...manifest.matchAll(/<desktop6:Service ([^>]*)\/>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));

test("the package asks for exactly the restricted capabilities STORE.md justifies, and no LocalSystem service", () => {
  assert.deepEqual(capabilities.sort(), ["allowElevation", "packagedServices", "runFullTrust"]);
  for (const c of capabilities) assert.match(store, new RegExp("`" + c + "`"), `STORE.md justifies ${c}`);
  assert.ok(!/localSystemServices|unvirtualizedResources|broadFileSystemAccess/.test(manifest.replace(/<!--[\s\S]*?-->/g, "")));
  assert.ok(services.every((s) => s.StartAccount !== "localSystem"), "a LocalSystem service would need localSystemServices");
});

test("the manifest is well-formed XML as makeappx reads it: no \"--\" inside a comment, every comment closed", () => {
  const comments = [...manifest.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]);
  for (const c of comments) assert.ok(!c.includes("--") && !c.endsWith("-"), `a comment holds "--": ${c.slice(0, 80)}`);
  assert.equal((manifest.match(/<!--/g) ?? []).length, comments.length, "every comment is closed");
});

test("one Windows service, GoldFlowServer, as LocalService, automatic, started with the explicit `service` argument", () => {
  assert.deepEqual(services, [{ Name: "GoldFlowServer", StartupType: "auto", StartAccount: "localService", Arguments: "service" }]);
  assert.match(manifest, /<desktop6:Extension Category="windows\.service" Executable="GoldFlowServer\.exe" EntryPoint="Windows\.FullTrustApplication">/);
});

test("Windows 10 2004 or later (packaged services), a Store-shaped identity, Hebrew and English", () => {
  const min = /MinVersion="10\.0\.(\d+)\.0"/.exec(manifest);
  assert.ok(min && Number(min[1]) >= 19041);
  assert.match(manifest, /<Identity Name="GoldFlow\.Server" Publisher="@PUBLISHER@" Version="@VERSION@" ProcessorArchitecture="@ARCH@" \/>/);
  assert.match(manifest, /<Resource Language="he-IL" \/>/);
  assert.match(manifest, /<Resource Language="en-US" \/>/);
  assert.match(build, /\$msixVersion = "\$version\.0"/, "the Store wants the fourth part 0");
});

test("the tile starts the exe with no argument (the app: setup, then status), and an alias for IT", () => {
  assert.match(manifest, /<Application Id="GoldFlowServer" Executable="GoldFlowServer\.exe" EntryPoint="Windows\.FullTrustApplication">/);
  assert.ok(!/Parameters=/.test(manifest), "no uap10:Parameters: the alias would get them too");
  assert.match(manifest, /<desktop:ExecutionAlias Alias="goldflow-server\.exe" \/>/);
  const program = text("host/src/Program.cs");
  assert.match(program, /if \(args\.Length == 0 && Environment\.UserInteractive\) o\.Command = "app";/);
});

test("the build: the official Node only, the manifest without a BOM, no script packaged, and it signs nothing", () => {
  assert.match(build, /OpenJS Foundation/);
  assert.match(build, /New-Object System\.Text\.UTF8Encoding\(\$false\)/);
  assert.match(build, /WriteAllText\(\(Join-Path \$stage "AppxManifest\.xml"\), \$manifest, \$noBom\)/);
  assert.match(build, /a script would be packaged/);
  assert.match(build, /a Hashavshevet file would be packaged/, "the Store package too carries no Hashavshevet file");
  assert.ok(!/signtool|Set-AuthenticodeSignature|\.pfx/i.test(build), "the Store signs the submitted package");
  assert.ok(!/Invoke-WebRequest|Invoke-RestMethod|curl|Start-BitsTransfer/i.test(build), "the build downloads nothing");
});

test("the CI install test: a throwaway certificate removed at the end, only 127.0.0.1, and a clean uninstall checked", () => {
  assert.match(ci, /Cert:\\CurrentUser\\My/);
  assert.match(ci, /Where-Object \{ \$_\.Thumbprint -eq \$cert\.Thumbprint \} \| Remove-Item/);
  assert.ok(!/Export-PfxCertificate|-Password/i.test(ci), "the private key never leaves the runner's store");
  assert.ok(!/https:\/\//.test(ci), "no address outside the runner");
  assert.ok(!/gold-mes\.vercel\.app/.test(ci));
  for (const what of ["the package is gone", "the service is gone", "the install folder is gone", "no GoldFlowServer process is left", "nothing was written under the install folder"])
    assert.ok(ci.includes(what), what);
});

test("the gate: the release workflow exists (stage 5), so every change here is installed by the merge and needs the owner's quoted yes", async () => {
  assert.ok(existsSync(join(repo, ".github", "workflows", "server-release.yml")), "server-release.yml publishes gold-flow-server/");
  const { agentGate } = await import("../../scripts/agent-gate.mjs");
  const read = (f) => ({ before: f === "gold-flow-server/version.json" ? '{ "version": "0.2.0" }' : "x", after: existsSync(join(repo, f)) ? readFileSync(join(repo, f), "utf8") : null });
  const r = agentGate({ changed: ["gold-flow-server/host/src/Program.cs", "gold-flow-server/version.json"], labels: [], read, body: "" });
  assert.ok(r.problems.some((p) => /agent-approved/.test(p)), "the label is required now");
  assert.ok(r.problems.some((p) => /quote the owner's yes/.test(p)), "and the owner's quote");
});

test("the installer files are UTF-8 without a BOM, and the scripts are plain ASCII (Windows PowerShell 5.1 reads them too)", () => {
  for (const f of ["installer/AppxManifest.xml", "installer/build-msix.ps1", "installer/ci-install-test.ps1", "installer/STORE.md"]) {
    const b = readFileSync(join(root, f));
    assert.ok(!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf), `${f}: no BOM`);
  }
  for (const f of ["installer/build-msix.ps1", "installer/ci-install-test.ps1"]) assert.ok(![...text(f)].some((c) => c.charCodeAt(0) > 127), `${f}: ASCII`);
});

// ── the app icon: the real GOLD FLOW "GF" logo (the owner 2.12) ──
const pngSize = (buf) => (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? [buf.readUInt32BE(16), buf.readUInt32BE(20)] : null);

test("the icon is the site's own GF logo (public/favicon.svg), not a drawing of our own", () => {
  assert.equal(readFileSync(join(root, "installer", "assets", "gf-logo.svg"), "utf8"), readFileSync(join(repo, "public", "favicon.svg"), "utf8"));
  assert.ok(!/Draw-Logo|DrawString/.test(build), "the build no longer draws a placeholder");
  assert.match(build, /Copy-Item \(Join-Path \$here "assets\\\*\.png"\)/);
  assert.match(build, /makepri/, "resources.pri, so Windows picks the right size for the taskbar and the Start menu");
});

test("every image the package and Windows ask for is there, at its size", () => {
  const want = [
    ...[100, 125, 150, 200, 400].map((s) => [`Square44x44Logo.scale-${s}.png`, Math.round((44 * s) / 100)]),
    ...[16, 24, 32, 48, 256].flatMap((t) => [[`Square44x44Logo.targetsize-${t}.png`, t], [`Square44x44Logo.targetsize-${t}_altform-unplated.png`, t]]),
    ...[100, 200, 400].map((s) => [`Square150x150Logo.scale-${s}.png`, (150 * s) / 100]),
    ...[100, 200, 400].map((s) => [`StoreLogo.scale-${s}.png`, (50 * s) / 100]),
    ["Square44x44Logo.png", 44],
    ["Square150x150Logo.png", 150],
    ["StoreLogo.png", 50],
  ];
  for (const [file, px] of want) assert.deepEqual(pngSize(readFileSync(join(root, "installer", "assets", file))), [px, px], file);
  for (const ref of manifest.matchAll(/(?:Logo|Square\w+Logo)="Assets\\([^"]+)"|<Logo>Assets\\([^<]+)<\/Logo>/g))
    assert.ok(existsSync(join(root, "installer", "assets", ref[1] ?? ref[2])), `the manifest names ${ref[1] ?? ref[2]}`);
});

test("the exe's icon: an .ico with 16 to 256 pixels, the exe's ApplicationIcon and the windows' and tray's resource", () => {
  const ico = readFileSync(join(root, "host", "src", "app.ico"));
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], "an icon file");
  const n = ico.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < n; i++) {
    const e = 6 + i * 16;
    const png = ico.subarray(ico.readUInt32LE(e + 12), ico.readUInt32LE(e + 12) + ico.readUInt32LE(e + 8));
    sizes.push(pngSize(png)[0]);
  }
  for (const s of [16, 24, 32, 48, 256]) assert.ok(sizes.includes(s), `${s} px`);
  const csproj = text("host/GoldFlowServer.Host.csproj");
  assert.match(csproj, /<ApplicationIcon>src\\app\.ico<\/ApplicationIcon>/);
  assert.match(csproj, /<EmbeddedResource Include="src\\app\.ico" LogicalName="app\.ico" \/>/);
  for (const f of ["host/src/Ui/StatusWindow.cs", "host/src/Ui/SetupWizard.cs"]) assert.match(text(f), /Icon = AppIcon\.Get\(\);/, f);
  assert.match(text("host/src/Ui/StatusWindow.cs"), /tray\.Icon = AppIcon\.Get\(\);/, "the tray icon too");
});

test("the WhatsApp code to scan is in the status window and on the setup's last page, from the local pipe only", () => {
  assert.match(text("host/src/Ui/StatusWindow.cs"), /Controls\.Add\(new QrPanel\(o\.PipeName\)\);/);
  assert.match(text("host/src/Ui/SetupWizard.cs"), /QrView\.Wanted\(choice\.Roles\)/);
  const panel = text("host/src/Ui/QrPanel.cs");
  assert.match(panel, /StatusPipe\.Query\(pipe, "qr", 1000\)/);
  assert.ok(!/WebRequest|HttpClient|SiteClient/.test(panel), "drawn from the pipe, never fetched from the site");
});
