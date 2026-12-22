// The CI runner role's scripts (the owner 14.12.2026: the checks run on GOLD SERVER; gold-flow-server/ci-runner/). They run only on a real
// Windows with WSL2, so these tests hold their text to the plan the owner approved: pinned downloads, the token on stdin only, a runner with no
// sudo, no Windows drives or programs inside the distro, the plant's network closed, a below-normal task under a non-admin account.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n"); // .ps1 is checked out CRLF (.gitattributes)
const provision = read("ci-runner/provision.sh");
const install = read("ci-runner/install.ps1");
const remove = read("ci-runner/remove.ps1");
const versions = JSON.parse(read("ci-runner/versions.json"));
const cs = read("host/src/Setup/CiRunner.cs");

test("the downloads are pinned: https from Ubuntu's and GitHub's own hosts, each with its sha256", () => {
  assert.match(versions.ubuntu.url, /^https:\/\/cloud-images\.ubuntu\.com\/wsl\/releases\/24\.04\/\d{8}\/ubuntu-noble-wsl-amd64-24\.04lts\.rootfs\.tar\.gz$/);
  assert.match(versions.runner.url, new RegExp(`^https://github\\.com/actions/runner/releases/download/v${versions.runner.version.replace(/\./g, "\\.")}/actions-runner-linux-x64-${versions.runner.version.replace(/\./g, "\\.")}\\.tar\\.gz$`));
  for (const v of [versions.ubuntu, versions.runner]) assert.match(v.sha256, /^[0-9a-f]{64}$/);
  assert.match(install, /\(Sha \$rootfs\) -ne \$versions\.ubuntu\.sha256/, "install.ps1 checks Ubuntu");
  assert.match(provision, /sha256sum -c --quiet -/, "provision.sh checks the runner");
  assert.match(install, /--runner-sha256 \$\(\$versions\.runner\.sha256\)/);
});

test("the files are embedded in the exe, and provision.sh keeps LF line ends (bash)", () => {
  const proj = read("host/GoldFlowServer.Host.csproj");
  for (const f of ["install.ps1", "remove.ps1", "provision.sh", "versions.json"]) {
    assert.match(proj, new RegExp(`<EmbeddedResource Include="\\.\\.\\\\ci-runner\\\\${f.replace(".", "\\.")}" LogicalName="ci-runner/${f.replace(".", "\\.")}" />`), f);
    assert.match(cs, new RegExp(`"${f.replace(".", "\\.")}"`), `CiRunner.Scripts has ${f}`);
  }
  assert.ok(!provision.includes("\r"), "no CR in provision.sh");
  assert.match(readFileSync(join(root, "..", ".gitattributes"), "utf8"), /^\*\.sh text eol=lf$/m, "git keeps it LF on Windows too");
});

test("provision.sh is valid bash, and so is the runner start script it writes", () => {
  execFileSync("bash", ["-n", join(root, "ci-runner/provision.sh")]);
  const body = provision.match(/^cat > \/usr\/local\/sbin\/gf-ci-run <<RUN\n([\s\S]*?)\nRUN$/m);
  assert.ok(body, "the gf-ci-run heredoc");
  const dir = mkdtempSync(join(tmpdir(), "gf-ci-"));
  const gen = join(dir, "gen.sh");
  writeFileSync(gen, `COUNT=2\ncat <<RUN\n${body[1]}\nRUN\n`);
  const run = execFileSync("bash", [gen], { encoding: "utf8" });
  writeFileSync(join(dir, "run.sh"), run);
  execFileSync("bash", ["-n", join(dir, "run.sh")]);
  assert.match(run, /for i in \$\(seq 1 2\); do/);
  assert.match(run, /echo "gf-ci alive \$\(date -u \+%s\) \$alive\/2"/, "the heartbeat CiRunner.State reads");
  assert.match(cs, /\^gf-ci alive \(\\d\+\) \(\\d\+\)\/\(\\d\+\)/, "the same line in CiRunner.cs");
});

test("provision.sh: the token comes on stdin, never as an argument; it refuses bad arguments", () => {
  assert.match(provision, /IFS= read -r TOKEN/);
  assert.ok(!/--token\)/.test(provision), "no --token argument");
  const r = spawnSync("bash", [join(root, "ci-runner/provision.sh"), "--repo", "https://evil.example/x/y"], { encoding: "utf8", input: "" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--repo must be https:\/\/github\.com/);
  const r2 = spawnSync("bash", [join(root, "ci-runner/provision.sh"), "--count", "9", "--repo", "https://github.com/a/b", "--name", "n", "--labels", "gold-ci"], { encoding: "utf8", input: "" });
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /--count is 1 to 4/);
});

test("provision.sh: the runner user has no sudo; the distro sees no Windows drive or program; the plant's network is closed", () => {
  assert.match(provision, /useradd --create-home --shell \/bin\/bash runner/);
  assert.match(provision, /passwd -l runner/);
  assert.match(provision, /gpasswd -d runner sudo/);
  assert.ok(!/NOPASSWD|usermod -aG sudo|adduser runner sudo/.test(provision), "never a sudoer");
  assert.ok(!/apt-get install[^\n]*\bsudo\b/.test(provision), "sudo is not installed for it");
  const conf = provision.match(/cat > \/etc\/wsl\.conf <<'CONF'\n([\s\S]*?)\nCONF/)[1];
  assert.match(conf, /\[automount\]\nenabled = false/);
  assert.match(conf, /\[interop\]\nenabled = false\nappendWindowsPath = false/);
  assert.match(conf, /\[boot\]\ncommand = \/usr\/local\/sbin\/gf-ci-net/);
  const net = provision.match(/cat > \/usr\/local\/sbin\/gf-ci-net <<'NET'\n([\s\S]*?)\nNET/)[1];
  for (const n of ["10.20.30.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "fc00::/7", "fe80::/10"]) assert.ok(net.includes(n), n);
  assert.match(net, /-d "\$gw" -p udp --dport 53 -j ACCEPT/, "DNS to the WSL gateway only");
  assert.match(provision, /--labels '\$LABELS'/);
  assert.match(provision, /ACTIONS_RUNNER_HOOK_JOB_STARTED=\/usr\/local\/sbin\/gf-ci-job-started/, "every job starts clean");
});

test("provision.sh builds in what the stage-2 jobs need, so they run without sudo: gh, jq and the PostgreSQL 18 client", () => {
  assert.match(provision, /apt-get install[^\n]* jq [^\n]*\bgh\b/);
  assert.match(provision, /apt-get install -y -qq --no-install-recommends postgresql-client-18/);
  assert.match(provision, /https:\/\/apt\.postgresql\.org\/pub\/repos\/apt noble-pgdg main/, "the same repository as backup.yml on GitHub's machines");
  const backup = readFileSync(join(root, "..", ".github/workflows/backup.yml"), "utf8");
  assert.match(backup, /\/usr\/lib\/postgresql\/18\/bin\/pg_dump/, "the path the job uses");
  assert.match(backup, /name: PostgreSQL client 18\n\s+if: steps\.gate\.outputs\.skip != '1' && runner\.environment == 'github-hosted'/, "sudo only on GitHub's machines");
});

test("install.ps1: gf-ci is never an administrator; the token is read from stdin and its file deleted; a below-normal task", () => {
  assert.match(install, /\$token = \[Console\]::In\.ReadLine\(\)/);
  assert.ok(!/\[string\]\$Token|-Token\b/.test(install), "no token parameter");
  assert.match(install, /finally \{\n\s+Remove-Item -LiteralPath \$tokenFile -Force/);
  // taken out of Administrators by the group's SID; not with the LocalAccounts group cmdlets, which failed on GOLD SERVER 16.12
  // ("Group S-1-5-32-544 was not found")
  assert.match(install, /SecurityIdentifier\("S-1-5-32-544"\)\)\.Translate/, "Administrators found by its SID");
  assert.match(install, /Invoke\("Remove", \("WinNT:\/\/" \+ \$env:COMPUTERNAME \+ "\/" \+ \$Account \+ ",user"\)\)/, "taken out of Administrators");
  assert.ok(!/LocalGroupMember/.test(install), "no *-LocalGroupMember");
  assert.ok(!/Add-LocalGroupMember/.test(install), "never added to a group");
  assert.match(install, /-RunLevel Limited/);
  assert.match(install, /-Priority 7/);
  assert.match(install, /-RestartCount 999 -RestartInterval \(New-TimeSpan -Minutes 1\)/);
  assert.match(install, /memory=\$\{MemoryGb\}GB/);
  assert.match(install, /\[GfLsa\]::Grant\(\$sid, "SeBatchLogonRight"\)/);
  assert.match(install, /"S-1-5-19=ReadAndExecute"/, "LocalService (GOLD FLOW Server) reads the logs, nothing more");
  assert.match(install, /exit 3010/, "WSL installed: restart first");
  // GOLD SERVER 16.12: after the restart the import failed with "The WSL 2 kernel file is not found": the kernel is installed before the distro
  const kernelAt = install.indexOf("Test-WslKernel"), importAt = install.indexOf("--import $Distro");
  assert.ok(kernelAt > 0 && kernelAt < importAt, "the WSL 2 kernel is checked and installed before the distro is imported");
  assert.match(install, /lxss\\tools\\kernel/, "the old inbox WSL's kernel file is looked for");
  assert.match(install, /Get-AuthenticodeSignature/, "the kernel package must be signed by Microsoft");
  assert.match(versions.wslKernel.url, /^https:\/\/wslstorestorage\.blob\.core\.windows\.net\/wslblob\/wsl_update_x64\.msi$/);
  assert.ok(!/Restart-Computer/.test(install), "never restarts Windows itself");
  // GOLD SERVER 16.12 evening: run as SYSTEM by the updater, `wsl --status` failed and the setup looped on 3010 with `wsl --install`.
  // Before the distro import (which runs as the runner's own account) wsl.exe is never asked anything.
  const beforeImport = install.slice(0, install.indexOf("# ── 2. the account ──"));
  assert.ok(!/& \$wsl\b/.test(beforeImport), "step 1 never runs wsl.exe (it fails as SYSTEM)");
  assert.ok(!/--install/.test(install), "never wsl --install");
  assert.match(beforeImport, /Get-WindowsOptionalFeature -Online -FeatureName \$feature/, "WSL is judged by the Windows features");
  assert.match(beforeImport, /"EnablePending"/, "a feature waiting for a restart asks for the restart, not a new install");
  assert.match(install, /\$Root -notmatch/, "the root is checked before use");
  for (const [k, v] of [["TaskName", "GOLD FLOW CI runner"], ["Labels", "gold-ci"]]) {
    assert.ok(cs.includes(`public const string ${k} = "${v}";`), `CiRunner.${k}`);
  }
  assert.ok(install.includes('$TaskName = "GOLD FLOW CI runner"'), "the same task name");
  assert.ok(install.includes('$Distro = "GoldFlowCI"') && remove.includes('$Distro = "GoldFlowCI"'), "the same distro");
  assert.ok(provision.includes("/usr/local/sbin/gf-ci-run") && install.includes("/usr/local/sbin/gf-ci-run"), "the task starts what provision wrote");
});

test("remove.ps1 takes away the task, the distro, the account and the root, and nothing else", () => {
  assert.match(remove, /Unregister-ScheduledTask -TaskName \$t/);
  assert.match(remove, /--unregister \$Distro/);
  assert.match(remove, /Remove-LocalUser -Name \$Account/);
  assert.match(remove, /Remove-Item -LiteralPath \$Root -Recurse -Force/);
  assert.ok(!/GOLD FLOW Server/.test(remove.replace(/^#.*$/gm, "")), "never a folder of GOLD FLOW Server itself");
});
