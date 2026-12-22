using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// the owner 13.12.2026: every local need in the server software and its setup. The time source tick (Windows Time + the UDP 123 rule,
    /// undone exactly) and the attendance role's page (stage 23: Adkanit's folders, a share's account, the service's write right), with
    /// stand-ins for the registry, the firewall and the folder rights: they run on mono and on the Windows job.
    /// </summary>
    public static class LocalNeedsTests
    {
        sealed class FakeTime : ITimeMachine
        {
            public readonly Dictionary<string, object> Values = new Dictionary<string, object>();
            public string Status = "Running";
            public int Restarts;
            static string K(string key, string name) { return key + "|" + name; }
            public object Get(string key, string name) { object v; return Values.TryGetValue(K(key, name), out v) ? v : null; }
            public void Set(string key, string name, object value) { Values[K(key, name)] = value; }
            public void Delete(string key, string name) { Values.Remove(K(key, name)); }
            public string ServiceStatus() { return Status; }
            public void Restart() { Restarts++; }
        }

        sealed class FakeFirewall : IFirewall
        {
            public readonly Dictionary<string, FirewallRule> Rules = new Dictionary<string, FirewallRule>();
            public bool Unreadable;
            public bool Exists(string name) { if (Unreadable) throw new UnauthorizedAccessException("denied"); return Rules.ContainsKey(name); }
            public void Set(FirewallRule r) { Rules[r.Name] = r; }
            public void Remove(string name) { Rules.Remove(name); }
        }

        sealed class PlainBox : ISecretBox
        {
            public byte[] Protect(byte[] p) { return p.Reverse().ToArray(); }
            public byte[] Unprotect(byte[] s) { return s.Reverse().ToArray(); }
        }

        static HostOptions Options()
        {
            return HostOptions.Parse(new[] { "console", "--data-dir", PortableTests.Temp() }, PortableTests.Temp());
        }

        /// <summary>a workgroup computer as Windows ships it: NTP client of time.windows.com, not a server, started by trigger</summary>
        static FakeTime Workgroup()
        {
            var m = new FakeTime();
            m.Set(@"TimeProviders\NtpServer", "Enabled", 0);
            m.Set("Config", "AnnounceFlags", 10);
            m.Set("Parameters", "Type", "NTP");
            m.Set("Parameters", "NtpServer", "time.windows.com,0x9");
            m.Set("", "Start", 3);
            return m;
        }

        static System.Security.SecureString Secure(string s)
        {
            var p = new System.Security.SecureString();
            foreach (var ch in s) p.AppendChar(ch);
            p.MakeReadOnly();
            return p;
        }

        public static void All(Runner r)
        {
            // ── the time source ──
            r.Run("time source: on serves NTP, announces itself, starts with Windows, takes the internet's time, and opens UDP 123 to the LAN only", () =>
            {
                var o = Options();
                var m = Workgroup();
                var fw = new FakeFirewall();
                var done = TimeSource.Apply(o, true, m, fw);
                Assert.Equal("time.on,time.ruleOn", string.Join(",", done), "what was done");
                Assert.Equal(1, (int)m.Get(@"TimeProviders\NtpServer", "Enabled"), "NtpServer Enabled");
                Assert.Equal(5, (int)m.Get("Config", "AnnounceFlags"), "AnnounceFlags");
                Assert.Equal(2, (int)m.Get("", "Start"), "automatic start");
                Assert.Equal("NTP", (string)m.Get("Parameters", "Type"), "type");
                Assert.Equal(TimeSource.Upstream, (string)m.Get("Parameters", "NtpServer"), "upstream");
                Assert.Equal(1, m.Restarts, "the service reads the values again");
                var rule = fw.Rules[TimeSource.RuleName];
                Assert.Equal(17, rule.Protocol, "UDP");
                Assert.Equal(123, rule.Port, "port 123");
                Assert.Equal("w32time", rule.Service, "the Windows Time service only");
                Assert.Equal("LocalSubnet", rule.RemoteAddresses, "local subnet only");
                Assert.Equal(3, rule.Profiles, "domain and private, never public");
                Assert.True(File.Exists(TimeSource.BeforeFile(o)), "what was there before is saved");
                Assert.Equal("running", TimeSource.State(m, fw).Key, "state");
            });

            r.Run("time source: unticking puts back exactly what was there (a missing value deleted again) and removes the rule", () =>
            {
                var o = Options();
                var m = Workgroup();
                m.Delete("Parameters", "NtpServer");
                var before = new Dictionary<string, object>(m.Values);
                var fw = new FakeFirewall();
                TimeSource.Apply(o, true, m, fw);
                // on twice keeps the first "before" (the real one), not the values the first run set
                TimeSource.Apply(o, true, m, fw);
                var done = TimeSource.Apply(o, false, m, fw);
                Assert.Equal("time.off,time.ruleOff", string.Join(",", done), "what was undone");
                Assert.Equal(string.Join(";", before.OrderBy(k => k.Key).Select(k => k.Key + "=" + k.Value)), string.Join(";", m.Values.OrderBy(k => k.Key).Select(k => k.Key + "=" + k.Value)), "the values as they were");
                Assert.True(!fw.Rules.ContainsKey(TimeSource.RuleName), "no rule");
                Assert.True(!File.Exists(TimeSource.BeforeFile(o)), "the saved state is gone");
                Assert.Equal(0, TimeSource.Apply(o, false, m, fw).Count, "off again: nothing to do");
            });

            r.Run("time source: in a domain the upstream is left to the domain; without the Windows Time service it refuses", () =>
            {
                var o = Options();
                var m = Workgroup();
                m.Set("Parameters", "Type", "NT5DS");
                var done = TimeSource.Apply(o, true, m, new FakeFirewall());
                Assert.Equal("time.onDomain", done[0], "said");
                Assert.Equal("NT5DS", (string)m.Get("Parameters", "Type"), "domain hierarchy kept");
                Assert.Equal("time.windows.com,0x9", (string)m.Get("Parameters", "NtpServer"), "upstream untouched");
                Assert.Equal(1, (int)m.Get(@"TimeProviders\NtpServer", "Enabled"), "still serves");
                var none = new FakeTime { Status = null };
                var threw = false;
                try { TimeSource.Apply(Options(), true, none, new FakeFirewall()); }
                catch (InvalidOperationException) { threw = true; }
                Assert.True(threw, "no W32Time: refused");
            });

            r.Run("time source: state says what is missing; a firewall the service cannot read is not counted", () =>
            {
                var o = Options();
                var m = Workgroup();
                var fw = new FakeFirewall();
                TimeSource.Apply(o, true, m, fw);
                fw.Rules.Clear();
                Assert.Equal("firewall", TimeSource.State(m, fw).Value, "rule gone");
                fw.Unreadable = true;
                Assert.Equal("running", TimeSource.State(m, fw).Key, "unreadable firewall");
                m.Set(@"TimeProviders\NtpServer", "Enabled", 0);
                Assert.Equal("ntp-server", TimeSource.State(m, fw).Value, "not serving");
                m.Status = "Stopped";
                Assert.Equal("service", TimeSource.State(m, fw).Value, "stopped");
            });

            r.Run("time source: a tick of plant computers only; it adds the host module \"time\" and setup.json says so", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "print" }, DataDir = @"D:\GoldFlowServer" };
                Assert.True(!Json.Strings(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "modules").Contains("time"), "off by default");
                c.TimeSource = true;
                Assert.True(Json.Strings(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "modules").Contains("time"), "listed when ticked");
                Assert.Equal(true, (bool)Json.ParseObject(SetupRun.SetupJson(c, "plant", DateTimeOffset.Now))["timeSource"], "setup.json");
                Assert.True(!Json.Strings(Json.ParseObject(SetupRun.CoreJson(c, "supplier")), "modules").Contains("time"), "never on a supplier");
                Assert.True(SetupRun.Check(c, "supplier", new MachineFacts(), Options()).Contains("time.plantOnly"), "refused on a supplier");
                Assert.True(SelfTest.HostModules.Contains("time"), "a host module: never 'coming later'");
            });

            r.Run("time source: the setup applies it, and a refusal is said while the rest goes on", () =>
            {
                var o = Options();
                var m = Workgroup();
                var fw = new FakeFirewall();
                var oldTime = SetupRun.Time;
                var oldFw = SetupRun.Firewall;
                try
                {
                    SetupRun.Time = () => m;
                    SetupRun.Firewall = () => fw;
                    var said = new List<string>();
                    T.Lang = "en";
                    SetupRun.ApplyTime(new SetupChoice { TimeSource = true }, "plant", o, said.Add);
                    Assert.True(fw.Rules.ContainsKey(TimeSource.RuleName), "rule on");
                    Assert.Contains("UDP port 123", string.Join("\n", said), "said");
                    SetupRun.ApplyTime(new SetupChoice { TimeSource = false }, "plant", o, said.Add);
                    Assert.True(!fw.Rules.ContainsKey(TimeSource.RuleName), "rule off");
                    SetupRun.Time = () => new FakeTime { Status = null };
                    said.Clear();
                    SetupRun.ApplyTime(new SetupChoice { TimeSource = true }, "plant", o, said.Add);
                    Assert.Contains("was not set", said[0], "refusal said");
                }
                finally
                {
                    SetupRun.Time = oldTime;
                    SetupRun.Firewall = oldFw;
                }
            });

            r.Run("clock: the offset is taken from the shortest round trip, and red only beyond 2 s after its uncertainty", () =>
            {
                var t0 = new DateTimeOffset(2026, 12, 13, 18, 0, 0, TimeSpan.Zero);
                var samples = new List<ClockCheck.Sample>
                {
                    new ClockCheck.Sample { Before = t0, After = t0.AddMilliseconds(900), SiteMs = t0.ToUnixTimeMilliseconds() + 9000 },
                    new ClockCheck.Sample { Before = t0.AddSeconds(1), After = t0.AddSeconds(1).AddMilliseconds(100), SiteMs = t0.AddSeconds(1).ToUnixTimeMilliseconds() + 50 + 2500 },
                };
                var off = ClockCheck.Offset(samples).Value;
                Assert.Equal(2.5, off.Key, "offset from the short sample");
                Assert.Equal(0.05, off.Value, "half the round trip");
                Assert.True(ClockCheck.Off(off.Key, off.Value, 2), "2.5 s ± 0.05 is off");
                Assert.True(!ClockCheck.Off(-2.1, 0.2, 2), "2.1 s ± 0.2 is not surely off");
                Assert.True(ClockCheck.Off(-2.5, 0.2, 2), "late counts too");
                Assert.True(ClockCheck.Offset(new List<ClockCheck.Sample>()) == null, "no sample");
            });

            r.Run("self-test: with the time source, a clock 3 s off is red and the source's state is a line; without it, 3 s is green", () =>
            {
                var o = SetupFolder(new[] { "print" }, c => c.TimeSource = true);
                T.Lang = "en";
                var env = Env(new[] { "print" }, "{}");
                env.ClockSamples = client => { var n = DateTimeOffset.UtcNow; return new List<ClockCheck.Sample> { new ClockCheck.Sample { Before = n, After = n.AddMilliseconds(40), SiteMs = n.ToUnixTimeMilliseconds() + 20 + 3000 } }; };
                env.TimeState = () => new KeyValuePair<string, string>("running", null);
                var lines = SelfTest.Run(o, env);
                Assert.True(lines.Any(l => l.Id == "clock" && l.Level == Level.Red && !l.Blocking), "red, not blocking: " + SelfTest.Format(lines));
                Assert.True(lines.Any(l => l.Id == "time" && l.Level == Level.Green), "source runs");
                env.TimeState = () => new KeyValuePair<string, string>("failed", "firewall");
                Assert.Contains("UDP 123", SelfTest.Format(SelfTest.Run(o, env)), "why");
                var plain = SetupFolder(new[] { "print" });
                lines = SelfTest.Run(plain, env);
                Assert.True(lines.Any(l => l.Id == "clock" && l.Level == Level.Green), "3 s without the source: green");
                Assert.True(!lines.Any(l => l.Id == "time"), "no time line without the tick");
                env.ClockSamples = client => { throw new SiteException("site.refused", "HTTP 404", 404); };
                lines = SelfTest.Run(o, env);
                Assert.True(lines.Any(l => l.Id == "clock" && l.Level == Level.Green), "an older site: the Date header, never red alone");
            });

            // ── Adkanit's folders (stage 23) ──
            r.Run("adkanit: a local folder or a share; anything else refused", () =>
            {
                foreach (var ok in new[] { "", null, @"D:\Adkanit", @"C:\Program Files (x86)\Adkanit\Import", @"\\GIL-PC\Adkanit", @"\\10.20.30.26\adkanit$\in" })
                    Assert.Null(AdkanitFolders.CheckPath(ok), "ok: " + ok);
                foreach (var bad in new[] { "Adkanit", @"D:", @"D:\a\..\b", @"\\GIL-PC", @"\\?\D:\x", @"\\.\pipe\x", @"D:\a|b", "D:\\a\nb", @"D:\a:b", "/tmp/x" })
                    Assert.Equal("adkanit.path", AdkanitFolders.CheckPath(bad), "bad: " + bad);
                Assert.Equal(@"\\GIL-PC\Adkanit", AdkanitFolders.ShareOf(@"\\GIL-PC\Adkanit\in\today"), "share");
                Assert.Null(AdkanitFolders.ShareOf(@"D:\x"), "local");
            });

            r.Run("adkanit: live needs the drop folder, parity the compare folder; a share needs an account; one computer for both", () =>
            {
                Func<AdkanitChoice, bool, string> chk = (c, sealedBefore) => string.Join(",", AdkanitFolders.Check(c, sealedBefore));
                Assert.Equal("", chk(new AdkanitChoice(), false), "watch with nothing: fine");
                Assert.Equal("adkanit.needDrop", chk(new AdkanitChoice { Mode = "live" }, false), "live");
                Assert.Equal("adkanit.needCompare", chk(new AdkanitChoice { Mode = "parity" }, false), "parity");
                Assert.Equal("adkanit.mode", chk(new AdkanitChoice { Mode = "go" }, false), "mode");
                Assert.Equal("adkanit.shareUser", chk(new AdkanitChoice { Mode = "live", DropDir = @"\\GIL-PC\Adkanit" }, false), "share without an account");
                Assert.Equal("", chk(new AdkanitChoice { Mode = "live", DropDir = @"\\GIL-PC\Adkanit" }, true), "an account sealed before");
                Assert.Equal("", chk(new AdkanitChoice { Mode = "live", DropDir = @"\\GIL-PC\Adkanit", CompareDir = @"\\gil-pc\hand", ShareUser = @"GIL-PC\goldflow" }, false), "same computer");
                Assert.Equal("adkanit.twoComputers", chk(new AdkanitChoice { DropDir = @"\\GIL-PC\Adkanit", CompareDir = @"\\OTHER\x", ShareUser = "u" }, false), "two computers");
                Assert.Equal("adkanit.shareUser", chk(new AdkanitChoice { DropDir = @"\\GIL-PC\Adkanit", ShareUser = "a\"b" }, false), "bad account name");
            });

            r.Run("adkanit: core.json gets the folders, the mode and the share, never the account or the password", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "attendance" } };
                c.Adkanit = new AdkanitChoice { Mode = "live", DropDir = @"\\GIL-PC\Adkanit", CompareDir = @"\\GIL-PC\hand", ShareUser = @"GIL-PC\goldflow", SharePassword = Secure("s3cret!") };
                var core = SetupRun.CoreJson(c, "plant");
                var a = Json.Obj(Json.Obj(Json.ParseObject(core), "settings"), "adkanit");
                Assert.Equal("live", Json.Str(a, "mode"), "mode");
                Assert.Equal(@"\\GIL-PC\Adkanit", Json.Str(a, "dropDir"), "drop");
                Assert.Equal(@"\\GIL-PC\Adkanit", Json.Str(a, "share"), "share");
                Assert.True(!core.Contains("goldflow") && !core.Contains("s3cret"), "no account, no password");
                var setup = SetupRun.SetupJson(c, "plant", DateTimeOffset.Now);
                Assert.True(!setup.Contains("s3cret"), "no password in setup.json");
                var back = SetupRun.SavedAdkanit(Json.ParseObject(setup), null);
                Assert.Equal(@"GIL-PC\goldflow", back.ShareUser, "the page shows the account again");
                Assert.Equal("live", back.Mode, "mode again");
            });

            r.Run("adkanit: a run with no page keeps the folders set before (by hand in core.json, or by the last setup)", () =>
            {
                var before = Json.ParseObject("{\"settings\":{\"adkanit\":{\"mode\":\"parity\",\"compareDir\":\"D:\\\\hand\"}}}");
                var c = new SetupChoice { Roles = new List<string> { "attendance" } };
                var kept = Json.Obj(Json.Obj(Json.ParseObject(SetupRun.KeepModuleSettings(SetupRun.CoreJson(c, "plant"), before)), "settings"), "adkanit");
                Assert.Equal("parity", Json.Str(kept, "mode"), "kept");
                var fromCore = SetupRun.SavedAdkanit(null, before);
                Assert.Equal(@"D:\hand", fromCore.CompareDir, "the page starts from core.json's folders");
                c.Adkanit = new AdkanitChoice { Mode = "watch" };
                var written = Json.Obj(Json.Obj(Json.ParseObject(SetupRun.KeepModuleSettings(SetupRun.CoreJson(c, "plant"), before)), "settings"), "adkanit");
                Assert.Equal("watch", Json.Str(written, "mode"), "the page's choice wins");
                c.Roles.Clear();
                Assert.True(Json.Obj(Json.Obj(Json.ParseObject(SetupRun.KeepModuleSettings(SetupRun.CoreJson(c, "plant"), before)), "settings"), "adkanit") == null, "role unticked: gone");
            });

            r.Run("adkanit: the service's write right read from the folder's rules (LocalService's groups count; a deny refuses)", () =>
            {
                var sids = AdkanitFolders.ServiceSids("S-1-5-80-1");
                const int Modify = 0x301bf, Read = 0x1200a9;
                Func<AceFact[], bool> can = aces => AdkanitFolders.ServiceCanWrite(aces, sids);
                Assert.True(!can(new[] { new AceFact { Sid = "S-1-5-32-544", Allow = true, Rights = 0x1f01ff, ToFiles = true } }), "administrators only");
                Assert.True(can(new[] { new AceFact { Sid = "S-1-5-19", Allow = true, Rights = Modify, ToFiles = true } }), "what Grant adds");
                Assert.True(can(new[] { new AceFact { Sid = "S-1-5-11", Allow = true, Rights = Modify, ToFiles = true } }), "authenticated users, modify");
                Assert.True(!can(new[] { new AceFact { Sid = "S-1-5-32-545", Allow = true, Rights = Read, ToFiles = true } }), "users, read only");
                Assert.True(!can(new[] { new AceFact { Sid = "S-1-5-11", Allow = true, Rights = AdkanitFolders.ListDirectory | AdkanitFolders.AddFile } }), "can add, cannot delete or rename");
                Assert.True(can(new[] { new AceFact { Sid = "S-1-1-0", Allow = true, Rights = AdkanitFolders.ListDirectory | AdkanitFolders.AddFile | AdkanitFolders.DeleteChild } }), "everyone with delete child");
                Assert.True(!can(new[] { new AceFact { Sid = "S-1-5-19", Allow = true, Rights = Modify, ToFiles = true }, new AceFact { Sid = "S-1-1-0", Allow = false, Rights = AdkanitFolders.AddFile } }), "a deny");
                Assert.True(!can(new[] { new AceFact { Sid = "S-1-5-19", Allow = true, Rights = Modify, ToFiles = true, InheritOnly = true } }), "inherit-only does not reach the folder");
            });

            r.Run("adkanit: apply seals the share's account, gives the right only to a local drop folder, and takes it back on undo", () =>
            {
                var o = Options();
                var granted = new List<string>();
                var revoked = new List<string>();
                var oldG = SetupRun.GrantWrite;
                var oldR = SetupRun.RevokeWrite;
                var oldBox = SetupRun.Box;
                try
                {
                    SetupRun.GrantWrite = granted.Add;
                    SetupRun.RevokeWrite = revoked.Add;
                    SetupRun.Box = () => new PlainBox();
                    var said = new List<string>();
                    var drop = PortableTests.Temp();
                    var c = new SetupChoice { Roles = new List<string> { "attendance" }, Adkanit = new AdkanitChoice { Mode = "live", DropDir = drop, GrantWrite = true } };
                    SetupRun.ApplyAdkanit(c, "plant", o, null, said.Add);
                    Assert.Equal(drop, granted.Single(), "granted");
                    Assert.Equal(drop, c.Adkanit.GrantedDir, "remembered");
                    var setup = Json.ParseObject(SetupRun.SetupJson(c, "plant", DateTimeOffset.Now));

                    // a share now: the old folder's right is taken back, the account sealed
                    var c2 = new SetupChoice { Roles = new List<string> { "attendance" }, Adkanit = new AdkanitChoice { Mode = "live", DropDir = @"\\GIL-PC\Adkanit", ShareUser = @"GIL-PC\goldflow", SharePassword = Secure("pw-1"), GrantWrite = true } };
                    SetupRun.ApplyAdkanit(c2, "plant", o, setup, said.Add);
                    Assert.Equal(drop, revoked.Single(), "the old right taken back");
                    Assert.Equal(1, granted.Count, "never a right on a share");
                    Assert.Null(c2.Adkanit.GrantedDir, "nothing granted now");
                    Assert.Null(c2.Adkanit.SharePassword, "the password is not kept in the choice");
                    var cred = AdkanitShare.Load(o, new PlainBox());
                    Assert.Equal(@"\\GIL-PC\Adkanit", cred[0], "share");
                    Assert.Equal(@"GIL-PC\goldflow", cred[1], "account");
                    Assert.Equal("pw-1", cred[2], "password");

                    // the role unticked: the share's account deleted
                    SetupRun.ApplyAdkanit(new SetupChoice { Roles = new List<string>() }, "plant", o, Json.ParseObject(SetupRun.SetupJson(c2, "plant", DateTimeOffset.Now)), said.Add);
                    Assert.True(!AdkanitShare.Sealed(o), "share account removed");
                }
                finally
                {
                    SetupRun.GrantWrite = oldG;
                    SetupRun.RevokeWrite = oldR;
                    SetupRun.Box = oldBox;
                }
            });

            r.Run("self-test: Adkanit's folders as the service sees them (the module's probe), red when it cannot write", () =>
            {
                T.Lang = "en";
                Func<string, string> state = folders => "{\"modules\":{\"adkanit\":{\"state\":\"live\"" + (folders != null ? ",\"folders\":" + folders : "") + "}}}";
                Action<SetupChoice> page = c => c.Adkanit = new AdkanitChoice { Mode = "live", DropDir = @"\\GIL-PC\Adkanit" };
                var o = SetupFolder(new[] { "attendance" }, page);
                Func<string, List<CheckLine>> run = folders => SelfTest.Run(o, Env(new[] { "attendance" }, state(folders))).Where(l => l.Id.StartsWith("adkanit", StringComparison.Ordinal)).ToList();
                Assert.Equal(Level.Green, run("{\"drop\":\"ok\",\"compare\":\"none\"}").Single().Level, "ok");
                var bad = run("{\"drop\":\"no-write\",\"compare\":\"none\",\"why\":\"EACCES\"}").Single();
                Assert.Equal(Level.Red, bad.Level, "no write");
                Assert.Contains("EACCES", bad.Text, "why");
                Assert.Contains("share", bad.Fix, "a share: check its account");
                Assert.Equal(Level.Red, run("{\"drop\":\"missing\"}").Single().Level, "missing");
                Assert.Equal(Level.Yellow, run(null).Single().Level, "not reported yet");
                Assert.True(!SelfTest.BlockingRed(SelfTest.Run(o, Env(new[] { "attendance" }, state("{\"drop\":\"missing\"}")))), "never blocks the setup");
            });
        }

        public static void Copies(Runner r)
        {
            // ── 7A: the local copies for real, from the setup ──
            r.Run("7A: the files mirror is live only when ticked (watch as before otherwise); the offline copy without a page opens no port", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "main" }, DataDir = @"D:\GoldFlowServer" };
                var core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.Equal("watch", Json.Str(Json.Obj(Json.Obj(core, "settings"), "files"), "mode"), "watch by default");
                Assert.True(!Json.Strings(core, "modules").Contains("offline"), "no offline copy by default");
                c.FilesLive = true;
                c.OfflineCopy = true;
                core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.Equal("live", Json.Str(Json.Obj(Json.Obj(core, "settings"), "files"), "mode"), "live when ticked");
                Assert.True(Json.Strings(core, "modules").Contains("offline"), "the copy runs");
                var off = Json.Obj(Json.Obj(core, "settings"), "offline");
                Assert.Equal(false, (bool)off["lan"], "no LAN page");
                Assert.True(!off.ContainsKey("port"), "no port");
                Assert.True(!SetupRun.OfflineOn(c, "plant"), "the firewall rule stays off");
                var setup = Json.ParseObject(SetupRun.SetupJson(c, "plant", DateTimeOffset.Now));
                Assert.Equal(true, (bool)setup["filesLive"], "setup.json files");
                Assert.Equal(true, (bool)setup["offlineCopy"], "setup.json copy");
                c.Roles = new List<string> { "print" };
                Assert.True(!Json.Strings(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "modules").Contains("offline"), "only under the main server role");
                c.Roles = new List<string> { "main" };
                c.OfflinePage = true;
                Assert.Equal(true, (bool)Json.Obj(Json.Obj(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "settings"), "offline")["lan"], "the page's tick still opens the page");
            });

            r.Run("7A: hello carries each copy's size and last copy, a closed list of fields; never a path or a folder name", () =>
            {
                var files = Json.ParseObject("{\"state\":\"running\",\"mode\":\"live\",\"files\":120,\"bytes\":5368709120,\"capBytes\":107374182400,\"lastSyncAt\":\"2026-12-13T16:00:00.000Z\",\"exportDay\":\"2026-12-13\",\"dir\":\"D:\\\\GoldFlowServer\\\\files\",\"pid\":42}");
                var h = Json.ParseObject(HostRuntime.HelloModule("files", "running", files));
                Assert.Equal("live", Json.Str(h, "mode"), "mode");
                Assert.Equal(5368709120.0, (double)h["bytes"], "bytes");
                Assert.Equal("2026-12-13T16:00:00.000Z", Json.Str(h, "lastSyncAt"), "last copy");
                Assert.True(!h.ContainsKey("dir") && !h.ContainsKey("pid"), "nothing outside the list");
                var adk = Json.ParseObject("{\"state\":\"live\",\"batches\":3,\"folders\":{\"drop\":\"no-write\",\"compare\":\"ok\",\"why\":\"EACCES \\\\\\\\GIL-PC\\\\x\"}}");
                var ha = HostRuntime.HelloModule("adkanit", "live", adk);
                Assert.Contains("\"drop\":\"no-write\"", ha, "folder words");
                Assert.True(!ha.Contains("GIL-PC") && !ha.Contains("EACCES"), "no path, no reason text: " + ha);
                Assert.Equal("{\"state\":\"running\"}", HostRuntime.HelloModule("whatsapp", "running", Json.ParseObject("{\"state\":\"running\",\"qr\":\"x\"}")), "other modules: the state only, as before");
                // 15.12: the entrance clock page's LAN address and its clocks, for the entrance computer's setup; nothing else
                var hk = Json.ParseObject(HostRuntime.HelloModule("kiosk", "listening", Json.ParseObject("{\"state\":\"listening\",\"ip\":\"10.20.30.7\",\"devices\":1,\"offsetMs\":-120,\"port\":8788,\"syncedAt\":\"x\"}")));
                Assert.Equal("10.20.30.7", Json.Str(hk, "ip"), "the kiosk's address");
                Assert.True(hk.ContainsKey("devices") && !hk.ContainsKey("port") && !hk.ContainsKey("syncedAt"), "only the listed facts");
            });

            // ── 8B: encrypted at rest ──
            r.Run("8B: BitLocker's answer as one word; the drive of the data folder; a yellow line when off, green when on, never red", () =>
            {
                Assert.Equal("on", AtRest.Word(1, 1), "on");
                Assert.Equal("encrypting", AtRest.Word(0, 2), "encrypting");
                Assert.Equal("off", AtRest.Word(0, 0), "off");
                Assert.Equal("unknown", AtRest.Word(null, null), "unknown");
                Assert.Equal("D:", AtRest.DriveOf(@"d:\GoldFlowServer"), "drive");
                Assert.Null(AtRest.DriveOf(@"\\srv\share"), "a share");
                var o = SetupFolder(new[] { "main" }, c => c.DataDir = @"D:\GoldFlowServer");
                T.Lang = "en";
                var env = Env(new[] { "main" }, "{}");
                env.BitLocker = d => "off";
                var line = SelfTest.Run(o, env).Single(l => l.Id == "at-rest");
                Assert.Equal(Level.Yellow, line.Level, "off is yellow");
                Assert.Contains("BitLocker", line.Fix, "how to fix");
                env.BitLocker = d => "on";
                Assert.Equal(Level.Green, SelfTest.Run(o, env).Single(l => l.Id == "at-rest").Level, "on is green");
                ConfigFile.Write(AtRest.File(o), AtRest.Json("D:", "on", DateTimeOffset.Now));
                var part = Json.ParseObject(AtRest.HelloPart(o));
                Assert.Equal("on", Json.Str(part, "bitlocker"), "hello");
                Assert.Equal("D:", Json.Str(part, "drive"), "drive in hello");
            });
        }

        /// <summary>Stage 24, plan item 9 (the owner 13.12: "להכניס לתוכנת השרת"): the local backup copy set up from the setup, its token sealed</summary>
        public static void Backup(Runner r)
        {
            r.Run("backup: the main server role writes settings.backup from the setup (14 days; live only when ticked); no main role, no backup", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "main" }, DataDir = @"D:\GoldFlowServer" };
                var b = Json.Obj(Json.Obj(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "settings"), "backup");
                Assert.Equal("watch", Json.Str(b, "mode"), "watch by default (beside the old script)");
                Assert.Equal(14.0, (double)b["keepDays"], "14 days");
                c.BackupLive = true;
                b = Json.Obj(Json.Obj(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "settings"), "backup");
                Assert.Equal("live", Json.Str(b, "mode"), "live when ticked");
                Assert.Equal(true, (bool)Json.ParseObject(SetupRun.SetupJson(c, "plant", DateTimeOffset.Now))["backupLive"], "setup.json remembers the tick");
                c.Roles = new List<string> { "print" };
                Assert.Null(Json.Obj(Json.Obj(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "settings"), "backup"), "no backup module, no settings");
                Assert.Equal(false, (bool)Json.ParseObject(SetupRun.SetupJson(c, "plant", DateTimeOffset.Now))["backupLive"], "the tick means nothing without the main role");
            });

            r.Run("backup: a run of the setup keeps what was set by hand (the old folder to compare, a keepDays), the setup owns only the mode", () =>
            {
                var before = Json.ParseObject("{\"modules\":[\"backup\"],\"settings\":{\"backup\":{\"mode\":\"watch\",\"compareDir\":\"C:\\\\GoldFlowBackup\",\"keepDays\":7}}}");
                var c = new SetupChoice { Roles = new List<string> { "main" }, DataDir = @"D:\GoldFlowServer", BackupLive = true };
                var b = Json.Obj(Json.Obj(Json.ParseObject(SetupRun.KeepModuleSettings(SetupRun.CoreJson(c, "plant"), before)), "settings"), "backup");
                Assert.Equal("live", Json.Str(b, "mode"), "the mode from the setup");
                Assert.Equal(@"C:\GoldFlowBackup", Json.Str(b, "compareDir"), "the old folder stays");
                Assert.Equal(7.0, (double)b["keepDays"], "a keepDays set before stays");
                var fresh = Json.Obj(Json.Obj(Json.ParseObject(SetupRun.KeepModuleSettings(SetupRun.CoreJson(c, "plant"), null)), "settings"), "backup");
                Assert.Equal(14.0, (double)fresh["keepDays"], "nothing before: 14");
            });

            r.Run("backup: live needs the main role; no token is fine (0.28.4: the copy comes through the site); a typed token must look like one", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "main" }, BackupLive = true };
                Assert.Null(SetupRun.CheckBackup(c, "plant", false), "live, no token: the site hands the links");
                Assert.Null(SetupRun.CheckBackup(c, "plant", true), "live, a token sealed before");
                c.BackupToken = "ghp_" + new string('a', 36);
                Assert.Null(SetupRun.CheckBackup(c, "plant", false), "live, a token typed");
                c.BackupToken = "ghp_ with spaces and more text";
                Assert.Equal("backup.tokenFormat", SetupRun.CheckBackup(c, "plant", true), "not a token");
                c.BackupToken = null;
                c.Roles = new List<string> { "print" };
                Assert.Equal("backup.needsMain", SetupRun.CheckBackup(c, "plant", true), "live without the main role");
                c.BackupLive = false;
                Assert.Null(SetupRun.CheckBackup(c, "plant", false), "watch with no token: the module waits, the self-test says so");
                Assert.True(BackupToken.Valid("github_pat_" + new string('B', 70)), "a fine-grained token");
                Assert.True(!BackupToken.Valid("short_1"), "too short");
            });

            r.Run("backup: the token is sealed under the data root (not in core.json or setup.json), handed to the backup module only, and deleted with the role", () =>
            {
                var box = SetupRun.Box;
                SetupRun.Box = () => new PlainBox();
                try
                {
                    var o = Options();
                    var token = "github_pat_" + new string('x', 60);
                    var c = new SetupChoice { Roles = new List<string> { "main" }, DataDir = @"D:\GoldFlowServer", BackupLive = true, BackupToken = token };
                    var said = new List<string>();
                    SetupRun.ApplyBackup(c, "plant", o, said.Add);
                    Assert.True(BackupToken.Sealed(o), "sealed");
                    Assert.True(BackupToken.SecretFile(o).StartsWith(o.DataDir, StringComparison.OrdinalIgnoreCase), "under the data root");
                    Assert.Null(c.BackupToken, "cleared after sealing");
                    Assert.True(!File.ReadAllText(BackupToken.SecretFile(o)).Contains(token), "not readable as it is");
                    Assert.True(!SetupRun.CoreJson(c, "plant").Contains(token) && !SetupRun.SetupJson(c, "plant", DateTimeOffset.Now).Contains(token), "never in the config");
                    var value = BackupToken.Load(o, new PlainBox());
                    Assert.Equal(token, Json.Str(Json.ParseObject(value), "token"), "the module's value");
                    var line = Json.ParseObject(HostRuntime.SecretLine(BackupToken.Module, value));
                    Assert.Equal("backup", Json.Str(line, "module"), "to the backup module only");
                    Assert.Equal("backup", Json.Str(line, "name"), "the name the module listens for (onSecret \"backup\")");
                    Assert.True(said.Count == 2, "sealed and the mode said: " + string.Join("|", said));
                    c.Roles = new List<string> { "print" };
                    SetupRun.ApplyBackup(c, "plant", o, said.Add);
                    Assert.True(!BackupToken.Sealed(o), "the main role unticked: the token is deleted");
                }
                finally { SetupRun.Box = box; }
            });

            r.Run("backup: hello carries the newest verified copy (day, when verified) and a short reason; never the folder", () =>
            {
                var st = Json.ParseObject("{\"state\":\"ok\",\"mode\":\"live\",\"kept\":14,\"latestDay\":\"2026-12-13\",\"newestAt\":\"2026-12-13T00:52:00.000Z\",\"totalBytes\":1000,\"freeBytes\":5000,\"why\":\"\",\"error\":\"\",\"dir\":\"D:\\\\GoldFlowServer\\\\data\\\\backup\"}");
                var h = Json.ParseObject(HostRuntime.HelloModule("backup", "ok", st));
                Assert.Equal("2026-12-13", Json.Str(h, "latestDay"), "the newest day");
                Assert.Equal("2026-12-13T00:52:00.000Z", Json.Str(h, "newestAt"), "when it was verified");
                Assert.Equal("live", Json.Str(h, "mode"), "mode");
                Assert.True(h.ContainsKey("why") && !h.ContainsKey("dir") && !h.ContainsKey("error"), "the closed list only");
            });

            r.Run("backup: the self-test: no token / refused / an old copy are red when this is the plant's copy, yellow beside the old script; a fresh copy is green", () =>
            {
                T.Lang = "en";
                var now = new DateTimeOffset(new DateTime(2026, 12, 13, 10, 0, 0, DateTimeKind.Local));
                Assert.Equal(10.5, BackupToken.AgeHours("2026-12-13", now.LocalDateTime).Value, "from the label's midnight less half an hour");
                Assert.Null(BackupToken.AgeHours("", now.LocalDateTime), "no copy");
                Func<bool, string, bool, CheckLine> line = (live, module, sealedToken) =>
                {
                    var o = SetupFolder(new[] { "main" }, c => c.BackupLive = live);
                    if (sealedToken) BackupToken.Seal(o, new PlainBox(), "ghp_" + new string('t', 36));
                    var env = Env(new[] { "main" }, "{\"modules\":{\"backup\":" + module + "}}");
                    env.Now = () => now;
                    return SelfTest.Run(o, env).Single(l => l.Id == "backup");
                };
                var noToken = line(true, "{\"state\":\"waiting-token\"}", false);
                Assert.Equal(Level.Red, noToken.Level, "live, no token: red");
                Assert.Contains("github.com/settings/personal-access-tokens", noToken.Fix, "the link to make one");
                Assert.Equal(Level.Yellow, line(false, "{\"state\":\"waiting-token\"}", false).Level, "watch, no token: yellow");
                Assert.Equal(Level.Red, line(true, "{\"state\":\"refused\"}", true).Level, "refused");
                var old = line(true, "{\"state\":\"ok\",\"latestDay\":\"2026-12-11\"}", true);
                Assert.Equal(Level.Red, old.Level, "58 hours old, live: red");
                Assert.Contains("58 hours", old.Text, "how old");
                Assert.Equal(Level.Yellow, line(false, "{\"state\":\"ok\",\"latestDay\":\"2026-12-11\"}", true).Level, "old, watch: yellow");
                var ok = line(true, "{\"state\":\"ok\",\"latestDay\":\"2026-12-13\"}", true);
                Assert.Equal(Level.Green, ok.Level, "fresh: green");
                Assert.True(!ok.Text.Contains("ghp_"), "never the token");
                Assert.Equal(Level.Red, line(true, "{\"state\":\"error\",\"why\":\"the download answered 500\",\"latestDay\":\"2026-12-13\"}", true).Level, "an error");
            });
        }

        static HostOptions SetupFolder(string[] roles, Action<SetupChoice> more = null)
        {
            var root = PortableTests.Temp();
            var o = HostOptions.Parse(new[] { "selftest", "--data-dir", root }, PortableTests.Temp());
            var c = new SetupChoice { Roles = roles.ToList(), DataDir = PortableTests.Temp() };
            if (more != null) more(c);
            ConfigFile.Write(SetupRun.SetupFile(o), SetupRun.SetupJson(c, "plant", DateTimeOffset.Now));
            ConfigFile.Write(SetupRun.CoreFile(o), SetupRun.CoreJson(c, "plant"));
            ConfigFile.Write(SetupRun.ServerFile(o), SetupRun.ServerJson(new PairResult { ServerId = "s1", Kind = "plant", Profile = "gold-server", PlantName = "אות הזהב" }, "https://x.test", DateTimeOffset.Now));
            return o;
        }

        static SelfTestEnv Env(string[] serviceRoles, string modulesState)
        {
            var mods = Json.ParseObject(modulesState);
            var inner = mods.ContainsKey("modules") ? Json.Write(mods["modules"]) : "{}";
            return new SelfTestEnv
            {
                ServiceStatus = () => "Running",
                PipeState = () => "{\"t\":\"state\",\"host\":{},\"core\":{\"t\":\"state\",\"core\":{\"roles\":" + Json.Array(serviceRoles) + "},\"modules\":" + inner + "}}",
                Token = (s, c) => { c.LastDate = DateTimeOffset.UtcNow; return 3600; },
                Printers = () => 2,
                FreeBytes = d => 200 * MachineFacts.Gb,
                ProbeWrite = d => null,
                Acl = root => new List<AclFinding>(),
                PipeWaitMs = 0,
            };
        }
    }
}
