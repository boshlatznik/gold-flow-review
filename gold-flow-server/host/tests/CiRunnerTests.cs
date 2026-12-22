using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// The CI runner role (the owner 14.12.2026, Setup/CiRunner.cs): who sees it, what it needs, what the setup hands the scripts (the token on
    /// stdin only), and the heartbeat. The scripts themselves run only on a real Windows with WSL2; a stand-in records the calls here.
    /// </summary>
    public static class CiRunnerTests
    {
        sealed class FakeCi : ICiMachine
        {
            public readonly List<string> Calls = new List<string>();
            public string Stdin;
            public int Code;
            public int Run(string script, IList<string> args, string stdinLine, Action<string> line)
            {
                Calls.Add(Path.GetFileName(script) + " " + string.Join(" ", args));
                Stdin = stdinLine;
                line("ran " + Path.GetFileName(script));
                return Code;
            }
        }

        static MachineFacts Facts(int build = 20348, long ramGb = 32, long freeC = 120)
        {
            var f = new MachineFacts { Printers = 1, Ci = new CiFacts { Build = build, RamBytes = ramGb * MachineFacts.Gb, WslExe = true } };
            f.Drives.Add(new DriveFact { Root = @"C:\", Fixed = true, System = true, FreeBytes = freeC * MachineFacts.Gb });
            f.Drives.Add(new DriveFact { Root = @"D:\", Fixed = true, System = false, FreeBytes = 500 * MachineFacts.Gb });
            return f;
        }

        const string Token = "AB12CD34EF56GH78IJ90KL12MN34";

        public static void All(Runner r)
        {
            r.Run("ci: the role is Gold Letter's own: shown on GOLD SERVER's profile (left off), never on a customer's or a supplier's", () =>
            {
                var ci = Catalog.Role("ci");
                Assert.NotNull(ci, "the role");
                Assert.True(ci.VendorOnly, "vendorOnly");
                Assert.Equal("ci-runner", string.Join(",", ci.Modules), "its one module");
                Assert.True(RolePlan.Shown(ci, "plant", "gold-server"), "GOLD SERVER");
                Assert.True(RolePlan.OffByProfile("gold-server", "ci"), "off until ticked");
                Assert.False(RolePlan.PreTicked("gold-server", "plant", Facts()).Contains("ci"), "never pre-ticked");
                Assert.False(RolePlan.Shown(ci, "plant", "customer-default"), "a customer's plant");
                Assert.False(RolePlan.Shown(ci, "plant", "print-only"), "a print-only computer");
                Assert.False(RolePlan.Shown(ci, "plant", null), "no profile");
                Assert.False(RolePlan.Shown(ci, "supplier", "external-supplier"), "a supplier");
                Assert.True(RolePlan.Shown(Catalog.Role("main"), "plant", "customer-default"), "other roles as before");
            });

            r.Run("ci: needs WSL2's Windows (19041+, wsl.exe), 8 GB of memory and 40 GB on the system drive; Server 2019 is refused", () =>
            {
                var ci = Catalog.Role("ci");
                Assert.Equal("", string.Join(",", RolePlan.Unmet(ci, "plant", Facts())), "GOLD SERVER-like");
                Assert.Equal("req.ciWindows", string.Join(",", RolePlan.Unmet(ci, "plant", Facts(build: 17763))), "Server 2019 (MAIN SERVER)");
                var noWsl = Facts(); noWsl.Ci.WslExe = false;
                Assert.Equal("", string.Join(",", RolePlan.Unmet(ci, "plant", noWsl)), "no wsl.exe yet on a new enough Windows: install.ps1 turns WSL on (Server 2022, 15.12)");
                Assert.Equal("", string.Join(",", RolePlan.Unmet(ci, "plant", Facts(build: 20348))), "Server 2022 (GOLD SERVER)");
                Assert.Equal("req.ciRam", string.Join(",", RolePlan.Unmet(ci, "plant", Facts(ramGb: 4))), "4 GB");
                Assert.Equal("req.ciDisk", string.Join(",", RolePlan.Unmet(ci, "plant", Facts(freeC: 20))), "C: nearly full (D: does not count)");
                var none = Facts(); none.Ci = null;
                Assert.Equal("req.ciWindows", string.Join(",", RolePlan.Unmet(ci, "plant", none)), "not read");
            });

            r.Run("ci: the Windows build comes from the registry, not Environment.OSVersion (6.2.9200 without a supportedOS manifest; GOLD SERVER 15.12)", () =>
            {
                Assert.Equal(20348, CiRunner.BuildFrom("20348", 9200), "Server 2022 read right although OSVersion says 9200");
                Assert.Equal(17763, CiRunner.BuildFrom(" 17763 ", 9200), "Server 2019");
                Assert.Equal(9200, CiRunner.BuildFrom(null, 9200), "no registry value: the fallback");
                Assert.Equal(9200, CiRunner.BuildFrom("abc", 9200), "not a number: the fallback");
                Assert.Equal(9200, CiRunner.BuildFrom("-5", 9200), "not a build: the fallback");
            });

            r.Run("ci: the memory cap is a quarter of the computer's, 4 to 8 GB", () =>
            {
                Assert.Equal(4, CiRunner.MemoryGb(8 * MachineFacts.Gb), "8 GB");
                Assert.Equal(4, CiRunner.MemoryGb(16 * MachineFacts.Gb), "16 GB");
                Assert.Equal(6, CiRunner.MemoryGb(24 * MachineFacts.Gb), "24 GB");
                Assert.Equal(8, CiRunner.MemoryGb(64 * MachineFacts.Gb), "64 GB");
                Assert.Equal(4, CiRunner.MemoryGb(0), "unknown");
            });

            r.Run("ci: a token is needed the first time and must look like GitHub's; a re-run may keep the runner", () =>
            {
                Assert.Equal("ci.token", CiRunner.Check(true, null, false), "first time");
                Assert.Null(CiRunner.Check(true, null, true), "kept");
                Assert.Null(CiRunner.Check(true, Token, false), "a token");
                Assert.Equal("ci.tokenFormat", CiRunner.Check(true, "ghp_abc def", false), "not a registration token");
                Assert.Equal("ci.tokenFormat", CiRunner.Check(true, "short", true), "too short");
                Assert.Null(CiRunner.Check(false, null, true), "unticked");
            });

            r.Run("ci: the setup hands install.ps1 the token on stdin only, with the repository, name, labels and caps as arguments", () =>
            {
                var root = Path.Combine(PortableTests.Temp(), "GoldFlowCI");
                var m = new FakeCi();
                var lines = new List<string>();
                var done = CiRunner.Apply(true, Token, root, "GOLD SERVER", 6, m, lines.Add);
                Assert.Equal("ci.on", string.Join(",", done), "done");
                Assert.Equal(1, m.Calls.Count, "one script");
                var call = m.Calls[0];
                Assert.True(call.StartsWith("install.ps1 -Root " + root, StringComparison.Ordinal), call);
                Assert.Contains("-RepoUrl https://github.com/boshlatznik/GOLD_MES", call, "repo");
                Assert.Contains("-Name GOLDSERVER", call, "name without the space");
                Assert.Contains("-Labels gold-ci", call, "label");
                Assert.Contains("-Count 2", call, "two runners");
                Assert.Contains("-MemoryGb 6", call, "cap");
                Assert.False(call.Contains(Token), "the token is never an argument");
                Assert.Equal(Token, m.Stdin, "the token on stdin");
                foreach (var s in CiRunner.Scripts) Assert.True(File.Exists(Path.Combine(root, s)), s + " written");
                foreach (var f in Directory.GetFiles(root, "*", SearchOption.AllDirectories)) Assert.False(File.ReadAllText(f).Contains(Token), "the token in " + f);
                Assert.False(File.ReadAllText(Path.Combine(root, "provision.sh")).Contains("\r"), "provision.sh keeps LF line ends (bash)");
            });

            r.Run("ci: exit 3010 = restart Windows; another code = failed; no token = kept as it is; unticked = removed", () =>
            {
                var root = Path.Combine(PortableTests.Temp(), "GoldFlowCI");
                var m = new FakeCi { Code = 3010 };
                Assert.Equal("ci.restart", string.Join(",", CiRunner.Apply(true, Token, root, "X", 4, m, _ => { })), "WSL installed");
                m.Code = 1;
                Assert.Equal("ci.failed", string.Join(",", CiRunner.Apply(true, Token, root, "X", 4, m, _ => { })), "failed");
                Directory.CreateDirectory(Path.Combine(root, "logs"));
                File.WriteAllText(CiRunner.LogFile(root), "");
                m.Calls.Clear();
                Assert.Equal("ci.kept", string.Join(",", CiRunner.Apply(true, null, root, "X", 4, m, _ => { })), "kept");
                Assert.Equal(0, m.Calls.Count, "nothing run");
                m.Code = 0;
                Assert.Equal("ci.off", string.Join(",", CiRunner.Apply(false, null, root, "X", 4, m, _ => { })), "removed");
                Assert.Equal("remove.ps1 -Root " + root, m.Calls.Single(), "remove.ps1 with the root only");
                Assert.Null(m.Stdin, "no secret to remove");
                var never = Path.Combine(PortableTests.Temp(), "never");
                m.Calls.Clear();
                Assert.Equal("", string.Join(",", CiRunner.Apply(false, null, never, "X", 4, m, _ => { })), "never here: nothing");
                Assert.Equal(0, m.Calls.Count, "nothing run");
            });

            r.Run("ci: SetupRun clears the token and says a thrown failure without stopping the setup", () =>
            {
                var root = Path.Combine(PortableTests.Temp(), "GoldFlowCI");
                var oldCi = SetupRun.Ci; var oldRoot = SetupRun.CiRoot; var oldFacts = SetupRun.CiFactsNow;
                try
                {
                    var m = new FakeCi();
                    SetupRun.Ci = () => m;
                    SetupRun.CiRoot = () => root;
                    SetupRun.CiFactsNow = () => new CiFacts { Build = 20348, RamBytes = 32 * MachineFacts.Gb, WslExe = true };
                    var c = new SetupChoice { Roles = new List<string> { "main", "ci" }, CiToken = Token };
                    var said = new List<string>();
                    SetupRun.ApplyCi(c, "plant", said.Add);
                    Assert.Null(c.CiToken, "cleared");
                    Assert.Contains("-MemoryGb 8", m.Calls.Single(), "a quarter of 32 GB");
                    SetupRun.Ci = () => { throw new InvalidOperationException("boom"); };
                    c.CiToken = Token;
                    said.Clear();
                    SetupRun.ApplyCi(c, "plant", said.Add);
                    Assert.Null(c.CiToken, "cleared on failure too");
                    Assert.Contains("boom", string.Join("|", said), "said");
                    // a supplier never runs it, whatever it ticked
                    m.Calls.Clear();
                    SetupRun.Ci = () => m;
                    Assert.False(CiRunner.On(new[] { "ci" }, "supplier"), "supplier");
                }
                finally { SetupRun.Ci = oldCi; SetupRun.CiRoot = oldRoot; SetupRun.CiFactsNow = oldFacts; }
            });

            r.Run("ci: the heartbeat: running, one runner down, stale, none, not set up", () =>
            {
                var now = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
                Func<long, string, string> beat = (ago, count) => "gf-ci alive " + (1_800_000_000 - ago) + " " + count + "\n";
                Assert.Equal("needs-setup", CiRunner.State(null, now), "no log");
                Assert.Equal("starting", CiRunner.State("√ Connected to GitHub\n", now), "no heartbeat yet");
                Assert.Equal("running", CiRunner.State(beat(600, "2/2") + "Listening for Jobs\n" + beat(60, "2/2"), now), "fresh");
                Assert.Equal("running", CiRunner.State(beat(60, "2/2").Replace("\n", "\r\n"), now), "CRLF from cmd");
                Assert.Equal("failed", CiRunner.State(beat(60, "1/2"), now), "one down");
                Assert.Equal("stopped", CiRunner.State(beat(60, "0/2"), now), "none alive");
                Assert.Equal("stopped", CiRunner.State(beat(13 * 60, "2/2"), now), "older than 12 minutes");
                Assert.Equal("needs-setup", CiRunner.State(CiRunner.ReadLogTail(PortableTests.Temp()), now), "no file");
            });

            r.Run("ci: core.json lists ci-runner (a host module, like time) only when the role is ticked on a plant computer", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "main", "ci" }, DataDir = @"D:\GoldFlowServer" };
                Assert.Contains("\"ci-runner\"", SetupRun.CoreJson(c, "plant"), "listed");
                c.Roles = new List<string> { "main" };
                Assert.False(SetupRun.CoreJson(c, "plant").Contains("ci-runner"), "not ticked");
                Assert.True(SelfTest.HostModules.Contains(CiRunner.Module), "the self-test knows it runs in the host");
            });

            r.Run("ci: runner names keep letters, digits, dot, dash and underscore", () =>
            {
                Assert.Equal("GOLDSERVER", CiRunner.RunnerName("GOLD SERVER"), "space");
                Assert.Equal("gold-flow", CiRunner.RunnerName("שרת"), "Hebrew only");
                Assert.Equal(36, CiRunner.RunnerName(new string('a', 50)).Length, "long");
            });
        }
    }
}
