using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// Stage 18 (offline 7a): the offline page's tick, its sealed code and its firewall rule, with no Windows API (a stand-in firewall
    /// and box): they run on mono and on the Windows job. Off by default; on only with the main server role; the rule is the narrow one.
    /// </summary>
    public static class OfflineTests
    {
        sealed class PlainBox : ISecretBox
        {
            public byte[] Protect(byte[] p) { return p.Reverse().ToArray(); }
            public byte[] Unprotect(byte[] s) { return s.Reverse().ToArray(); }
        }

        sealed class FakeFirewall : IFirewall
        {
            public readonly Dictionary<string, FirewallRule> Rules = new Dictionary<string, FirewallRule>();
            public bool Refuse;
            public bool Exists(string name) { return Rules.ContainsKey(name); }
            public void Set(FirewallRule r) { if (Refuse) throw new UnauthorizedAccessException("access denied"); Rules[r.Name] = r; }
            public void Remove(string name) { Rules.Remove(name); }
        }

        static HostOptions Options()
        {
            return HostOptions.Parse(new[] { "console", "--data-dir", PortableTests.Temp(), "--node", @"C:\Program Files\WindowsApps\GoldFlow\runtime\node.exe" }, PortableTests.Temp());
        }

        public static void All(Runner r)
        {
            r.Run("offline: the code's hash is PBKDF2-SHA256 and equals the Node side's vector (test/offline.test.mjs)", () =>
            {
                var salt = Enumerable.Range(0, 16).Select(i => (byte)i).ToArray();
                Assert.Equal("tIFsGwiFLIYn0OKhUxTzYov4DnH6Yj8p5AMr6pTT0xw=", Convert.ToBase64String(OfflineAccess.Hash("246810", salt, 100000)), "the shared vector");
                var made = Json.ParseObject(OfflineAccess.Make("246810", salt, 100000));
                Assert.Equal("pbkdf2-sha256", Json.Str(made, "alg"), "alg");
                Assert.Equal("AAECAwQFBgcICQoLDA0ODw==", Json.Str(made, "salt"), "salt");
                Assert.True(!OfflineAccess.Make("246810").Contains("246810"), "the code itself is not in the value");
                Assert.True(OfflineAccess.Make("246810") != OfflineAccess.Make("246810"), "a new salt every time");
                foreach (var bad in new[] { null, "", "12345", "1234567890123", "12a456", " 123456" }) Assert.True(!OfflineAccess.ValidCode(bad), "refused: " + bad);
            });

            r.Run("offline: off by default; the tick adds the module and its settings only with the main server role of a plant computer", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "main", "print" }, DataDir = @"D:\GoldFlowServer" };
                var core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.True(!Json.Strings(core, "modules").Contains("offline"), "not without the tick");
                Assert.True(Json.Obj(Json.Obj(core, "settings"), "offline") == null, "no settings");
                Assert.Equal(false, (bool)Json.ParseObject(SetupRun.SetupJson(c, "plant", DateTimeOffset.Now))["offlinePage"], "setup.json says off");

                c.OfflinePage = true;
                core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.True(Json.Strings(core, "modules").Contains("offline"), "the module");
                var s = Json.Obj(Json.Obj(core, "settings"), "offline");
                Assert.Equal(true, (bool)s["lan"], "lan");
                Assert.Equal(8787.0, Convert.ToDouble(s["port"]), "port");
                Assert.True(Json.Obj(Json.Obj(core, "settings"), "printers") != null, "the printers settings stay");

                c.Roles = new List<string> { "print" };
                Assert.True(!Json.Strings(Json.ParseObject(SetupRun.CoreJson(c, "plant")), "modules").Contains("offline"), "not without the main server role");
                c.Roles = new List<string> { "main" };
                Assert.True(!Json.Strings(Json.ParseObject(SetupRun.CoreJson(c, "supplier")), "modules").Contains("offline"), "never on a supplier's computer");
            });

            r.Run("offline: the tick needs the main role and a 6-12 digit code, or one already sealed", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "main" }, OfflinePage = true };
                Assert.Equal("offline.code", SetupRun.CheckOffline(c, "plant", false), "no code, none sealed");
                Assert.Null(SetupRun.CheckOffline(c, "plant", true), "keep the sealed one");
                c.OfflineCode = "12ab56";
                Assert.Equal("offline.code", SetupRun.CheckOffline(c, "plant", true), "not digits");
                c.OfflineCode = "135790";
                Assert.Null(SetupRun.CheckOffline(c, "plant", false), "ok");
                Assert.Equal("offline.needsMain", SetupRun.CheckOffline(c, "supplier", false), "a supplier");
                c.Roles = new List<string> { "print" };
                Assert.Equal("offline.needsMain", SetupRun.CheckOffline(c, "plant", false), "no main role");
                c.OfflinePage = false;
                Assert.Null(SetupRun.CheckOffline(c, "plant", false), "not ticked: nothing to check");
            });

            r.Run("offline: the firewall rule is inbound TCP on the page's port, local subnet, node.exe, domain and private only", () =>
            {
                var o = Options();
                var rule = OfflineFirewall.Rule(o, 8787);
                Assert.Equal("GOLD FLOW Server offline page", rule.Name, "name");
                Assert.Equal(8787, rule.Port, "port");
                Assert.Equal("LocalSubnet", rule.RemoteAddresses, "local subnet only");
                Assert.Equal(o.NodePath, rule.Program, "the runtime that listens, nothing else");
                Assert.Equal(3, rule.Profiles, "domain + private, never public");
                foreach (var bad in new[] { 0, 80, 1023, 65536 })
                {
                    var threw = false;
                    try { OfflineFirewall.Rule(o, bad); } catch (ArgumentException) { threw = true; }
                    Assert.True(threw, "port " + bad);
                }
            });

            r.Run("offline: apply seals only the hash and opens the rule; unticked removes both; a refusing firewall is said, not hidden", () =>
            {
                var o = Options();
                var fw = new FakeFirewall();
                var box = new PlainBox();
                var oldFw = SetupRun.Firewall;
                var oldBox = SetupRun.Box;
                SetupRun.Firewall = () => fw;
                SetupRun.Box = () => box;
                try
                {
                    var said = new List<string>();
                    var c = new SetupChoice { Roles = new List<string> { "main" }, OfflinePage = true, OfflineCode = "975310" };
                    SetupRun.ApplyOffline(c, "plant", o, said.Add);
                    Assert.True(fw.Exists(OfflineFirewall.RuleName), "the rule is on");
                    Assert.True(OfflineAccess.Sealed(o), "sealed");
                    var raw = File.ReadAllBytes(OfflineAccess.SecretFile(o));
                    Assert.True(!System.Text.Encoding.UTF8.GetString(raw).Contains("975310") && !System.Text.Encoding.UTF8.GetString(box.Unprotect(raw)).Contains("975310"), "the code is not on disk, sealed or not");
                    Assert.Null(c.OfflineCode, "the typed code is dropped");
                    Assert.Contains("pbkdf2-sha256", OfflineAccess.Load(o, box), "the module's value");
                    Assert.True(!said.Any(l => l.Contains("975310")), "never said");

                    // a re-run without a new code keeps the sealed one
                    var before = File.ReadAllBytes(OfflineAccess.SecretFile(o));
                    SetupRun.ApplyOffline(new SetupChoice { Roles = new List<string> { "main" }, OfflinePage = true }, "plant", o, said.Add);
                    Assert.True(before.SequenceEqual(File.ReadAllBytes(OfflineAccess.SecretFile(o))), "kept");

                    SetupRun.ApplyOffline(new SetupChoice { Roles = new List<string> { "main" } }, "plant", o, said.Add);
                    Assert.True(!fw.Exists(OfflineFirewall.RuleName), "the rule is removed");
                    Assert.True(!OfflineAccess.Sealed(o), "the hash is removed");

                    fw.Refuse = true;
                    said.Clear();
                    SetupRun.ApplyOffline(new SetupChoice { Roles = new List<string> { "main" }, OfflinePage = true, OfflineCode = "975310" }, "plant", o, said.Add);
                    Assert.True(said.Any(l => l.Contains("access denied")), "the refusal is said");
                    Assert.True(!fw.Exists(OfflineFirewall.RuleName), "and the page stays closed");
                }
                finally
                {
                    SetupRun.Firewall = oldFw;
                    SetupRun.Box = oldBox;
                }
            });

            r.Run("offline: the code never goes on the command line; the firewall verb is offline-page on|off only", () =>
            {
                var threw = false;
                try { HostOptions.Parse(new[] { "setup", "--offline-code", "123456" }, PortableTests.Temp()); } catch (ArgumentException e) { threw = e.Message.Contains("stdin"); }
                Assert.True(threw, "--offline-code refused");
                var o = HostOptions.Parse(new[] { "setup", "--silent", "--offline-page", "--offline-code-stdin", "--offline-port", "8800" }, PortableTests.Temp());
                Assert.True(o.OfflinePage && o.OfflineCodeStdin, "flags");
                Assert.Equal(8800, o.OfflinePort, "port");
                var f = HostOptions.Parse(new[] { "firewall-rule", "offline-page", "on" }, PortableTests.Temp());
                Assert.Equal("firewall-rule", f.Command, "command");
                Assert.Equal("offline-page,on", string.Join(",", f.Rest), "args");
            });

            r.Run("kiosk: the entrance clock role opens port 8788 to the local subnet for node.exe only; unticked removes it; a refusal is said", () =>
            {
                var o = Options();
                var fw = new FakeFirewall();
                var oldFw = SetupRun.Firewall;
                SetupRun.Firewall = () => fw;
                try
                {
                    var said = new List<string>();
                    Assert.True(KioskFirewall.On(new List<string> { "main", "kiosk" }, "plant"), "the role");
                    Assert.True(!KioskFirewall.On(new List<string> { "main", "print" }, "plant"), "not without the role");
                    Assert.True(!KioskFirewall.On(new List<string> { "kiosk" }, "supplier"), "never on a supplier's computer");
                    SetupRun.ApplyKiosk(new SetupChoice { Roles = new List<string> { "main", "kiosk" } }, "plant", o, said.Add);
                    var rule = fw.Rules[KioskFirewall.RuleName];
                    Assert.Equal(8788, rule.Port, "port");
                    Assert.Equal("LocalSubnet", rule.RemoteAddresses, "local subnet only");
                    Assert.Equal(3, rule.Profiles, "domain and private only");
                    Assert.Equal(o.NodePath, rule.Program, "node.exe only");
                    Assert.True(!fw.Exists(OfflineFirewall.RuleName), "the offline page's rule is not touched");
                    var core = Json.ParseObject(SetupRun.CoreJson(new SetupChoice { Roles = new List<string> { "main", "kiosk" }, DataDir = @"D:\GoldFlowServer" }, "plant"));
                    Assert.True(Json.Strings(core, "modules").Contains("kiosk"), "the module goes into core.json");

                    SetupRun.ApplyKiosk(new SetupChoice { Roles = new List<string> { "main" } }, "plant", o, said.Add);
                    Assert.True(!fw.Exists(KioskFirewall.RuleName), "unticked: removed");

                    fw.Refuse = true;
                    said.Clear();
                    SetupRun.ApplyKiosk(new SetupChoice { Roles = new List<string> { "kiosk" } }, "plant", o, said.Add);
                    Assert.True(said.Any(l => l.Contains("access denied")), "the refusal is said");
                }
                finally
                {
                    SetupRun.Firewall = oldFw;
                }
            });
        }
    }
}
