using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.AccessControl;
using System.Text;
using System.Threading;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Tests
{
    /// <summary>The rules of the first-run setup (stage 4, the installer), with no Windows API: they run on mono and on the Windows job.</summary>
    public static class SetupTests
    {
        static MachineFacts Facts(int printers = 1, long freeD = 200 * MachineFacts.Gb)
        {
            var f = new MachineFacts { Printers = printers };
            f.Drives.Add(new DriveFact { Root = @"C:\", Fixed = true, System = true, FreeBytes = 50 * MachineFacts.Gb });
            if (freeD > 0) f.Drives.Add(new DriveFact { Root = @"D:\", Fixed = true, System = false, FreeBytes = freeD });
            f.Drives.Add(new DriveFact { Root = @"E:\", Fixed = false, System = false, FreeBytes = 500 * MachineFacts.Gb });
            return f;
        }

        public static void All(Runner r)
        {
            // ── JSON ──
            r.Run("json: objects, arrays, numbers, escapes, Hebrew and a leading BOM", () =>
            {
                var o = Json.ParseObject("\uFEFF{\"a\":[1,2.5,-3e2,true,false,null],\"s\":\"\\u05e9\\\"x\\n\",\"h\":\"שרת\",\"o\":{}}");
                var a = (List<object>)o["a"];
                Assert.Equal(6, a.Count, "array");
                Assert.Equal(2.5, (double)a[1], "number");
                Assert.Equal(-300.0, (double)a[2], "exponent");
                Assert.Equal("ש\"x\n", Json.Str(o, "s"), "escapes");
                Assert.Equal("שרת", Json.Str(o, "h"), "Hebrew");
            });
            r.Run("json: broken text is refused, not guessed", () =>
            {
                foreach (var bad in new[] { "", "{", "{\"a\":}", "[1,]", "{\"a\":1} x", "\"\\q\"", "nul" })
                {
                    var threw = false;
                    try { Json.Parse(bad); }
                    catch (FormatException) { threw = true; }
                    Assert.True(threw, "refused: " + bad);
                }
            });
            r.Run("json: what Quote writes, Parse reads back", () =>
            {
                var s = "a\"b\\c\n\t\u0001 שרת";
                Assert.Equal(s, (string)Json.Parse(Json.Quote(s)), "round trip");
            });

            // ── the catalog ──
            r.Run("catalog: every role has its line and its needs in Hebrew and English, and the Hebrew is Hebrew", () =>
            {
                Assert.Equal("main,print,erp,whatsapp,attendance,kiosk,ci,supplier-print", string.Join(",", Catalog.Roles.Select(x => x.Id)), "the site's roles, in order");
                foreach (var role in Catalog.Roles)
                    foreach (var t in new[] { role.Name, role.Line, role.Needs })
                    {
                        Assert.True(!string.IsNullOrEmpty(Catalog.Pick(t, "en")), role.Id + " en");
                        Assert.True(Catalog.Pick(t, "he").Any(c => c >= '\u05d0' && c <= '\u05ea') || role.Id == "whatsapp" && t == role.Name, role.Id + " he");
                    }
                Assert.Equal(100, Catalog.DataCapGb, "cap");
            });
            r.Run("texts: every key has Hebrew and English; Hebrew is the default", () =>
            {
                foreach (var key in Catalog.StringKeys)
                {
                    Assert.True(Catalog.Text(key, "he") != key && Catalog.Text(key, "en") != key, key);
                }
                T.Lang = "he";
                Assert.Equal("הבא", T.S("wiz.next"), "he");
                T.Lang = "en";
                Assert.Equal("Next", T.S("wiz.next"), "en");
                T.Lang = "he";
                Assert.Equal(null, T.NormalizeLang("th"), "only he and en");
            });

            // ── roles ──
            r.Run("roles: a supplier code offers only external supplier printing; a plant code never offers it", () =>
            {
                Assert.Equal("supplier-print", string.Join(",", Catalog.Roles.Where(x => RolePlan.Offered(x, "supplier")).Select(x => x.Id)), "supplier");
                Assert.True(!Catalog.Roles.Where(x => RolePlan.Offered(x, "plant")).Any(x => x.Id == "supplier-print"), "plant");
                Assert.Contains("req.supplierCodeOnly", string.Join(",", RolePlan.Unmet(Catalog.Role("supplier-print"), "plant", Facts())), "plant code");
                Assert.Contains("req.plantCodeOnly", string.Join(",", RolePlan.Unmet(Catalog.Role("main"), "supplier", Facts())), "supplier code");
            });
            r.Run("roles: Hashavshevet is in this version (stage 13, read-only discovery), tickable only where it is installed; never pre-ticked", () =>
            {
                Assert.True(!string.Join(",", RolePlan.Unmet(Catalog.Role("erp"), "plant", Facts())).Contains("req.notInThisVersion"), "compiled in");
                Assert.Contains("req.erpMissing:erp", string.Join(",", RolePlan.Check(new[] { "erp" }, "plant", Facts())), "a computer without Hashavshevet cannot tick it");
                Assert.True(!RolePlan.PreTicked("gold-server", "plant", Facts()).Contains("erp"), "never pre-ticked");
            });
            r.Run("roles: a requirement not met is said and blocks the tick (110 GB for the main server, a printer to print)", () =>
            {
                Assert.Equal(0, RolePlan.Unmet(Catalog.Role("main"), "plant", Facts()).Count, "200 GB on D:");
                Assert.Contains("req.mainDisk", string.Join(",", RolePlan.Unmet(Catalog.Role("main"), "plant", Facts(freeD: 109 * MachineFacts.Gb))), "109 GB");
                Assert.Contains("req.printer", string.Join(",", RolePlan.Unmet(Catalog.Role("print"), "plant", Facts(printers: 0))), "no printer");
                Assert.Contains("req.printer", string.Join(",", RolePlan.Unmet(Catalog.Role("supplier-print"), "supplier", Facts(printers: 0))), "supplier, no printer");
                Assert.Equal(0, RolePlan.Unmet(Catalog.Role("whatsapp"), "plant", Facts(printers: 0, freeD: 0)).Count, "whatsapp needs neither");
            });
            r.Run("main-server profile (stage 11): main + print pre-ticked on MAIN SERVER; Hashavshevet offered and met there but left off, said under it", () =>
            {
                Func<int, MachineFacts> mainServer = printers =>
                {
                    var f = Facts(printers);
                    f.Erp = new GoldFlow.Server.Erp.ErpFacts();
                    f.Erp.Products.Add(new GoldFlow.Server.Erp.ErpProduct { Name = "Hashavshevet", Publisher = "Wizsoft" });
                    f.Erp.SqlInstances.Add(new GoldFlow.Server.Erp.SqlInstance { Name = "WIZSOFT", Service = "MSSQL$WIZSOFT", State = "Running" });
                    return f;
                };
                var facts = mainServer(1);
                Assert.Equal("main,print,whatsapp,attendance,kiosk", string.Join(",", RolePlan.PreTicked("main-server", "plant", facts)), "the profile's roles: the same local roles as GOLD SERVER (the owner 16.12, a real backup)");
                Assert.Equal("main,whatsapp,attendance,kiosk", string.Join(",", RolePlan.PreTicked("main-server", "plant", mainServer(0))), "no printer: no printing");
                Assert.Equal("", string.Join(",", RolePlan.Unmet(Catalog.Role("erp"), "plant", facts)), "Hashavshevet is there and could be ticked");
                Assert.Equal("erp", string.Join(",", Catalog.ProfileOffRoles("main-server")), "left off by the profile");
                Assert.True(RolePlan.OffByProfile("main-server", "erp"), "the page says so under the role");
                Assert.True(!RolePlan.OffByProfile("main-server", "main") && !RolePlan.OffByProfile("gold-server", "erp"), "only there");
                Assert.Equal("", string.Join(",", Catalog.ProfileOffRoles("nonsense")), "unknown profile");
                foreach (var p in new[] { "gold-server", "main-server", "print-only", "customer-default" })
                    Assert.True(!RolePlan.PreTicked(p, "plant", facts).Contains("erp"), "never pre-ticked by " + p);
                var c = new SetupChoice { Roles = RolePlan.PreTicked("main-server", "plant", facts), DataDir = @"D:\GoldFlowServer" };
                var core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.Equal("backup,monitor,cache,files,print,printers,whatsapp,adkanit,lumen,kiosk", string.Join(",", Json.Strings(core, "modules")), "core.json modules");
                Assert.Contains("\"erpAccount\": null", SetupRun.SetupJson(c, "plant", DateTimeOffset.Now), "no Hashavshevet account asked or stored");
                Assert.True(!RolePlan.Modules(c.Roles, "plant").Contains("erp-hashavshevet"), "no ERP module in the main service's list");
            });
            r.Run("roles: the profile only pre-ticks, and only what is met", () =>
            {
                Assert.Equal("main,print,whatsapp,attendance,kiosk", string.Join(",", RolePlan.PreTicked("gold-server", "plant", Facts())), "gold-server");
                Assert.Equal("main,whatsapp,attendance,kiosk", string.Join(",", RolePlan.PreTicked("gold-server", "plant", Facts(printers: 0))), "no printer");
                Assert.Equal("supplier-print", string.Join(",", RolePlan.PreTicked("external-supplier", "supplier", Facts())), "supplier");
                Assert.Equal("", string.Join(",", RolePlan.PreTicked("nonsense", "plant", Facts())), "unknown profile");
            });
            r.Run("roles: only the ticked roles' modules are enabled; a supplier never gets a plant module", () =>
            {
                Assert.Equal("print,printers,cache", string.Join(",", RolePlan.Modules(new[] { "print" }, "plant")), "print");
                Assert.Equal("backup,monitor,cache,files,print,printers,whatsapp", string.Join(",", RolePlan.Modules(new[] { "whatsapp", "print", "main" }, "plant")), "union, stable order, no duplicates");
                Assert.Equal("supplier-print,printers,cache", string.Join(",", RolePlan.Modules(new[] { "supplier-print", "main" }, "supplier")), "supplier filter");
                Assert.True(!RolePlan.Modules(new[] { "supplier-print" }, "plant").Contains("supplier-print"), "plant never runs supplier-print");
            });
            r.Run("roles: a choice that is never right is refused before the one-time code is used", () =>
            {
                Assert.Equal("roles.none", RolePlan.CheckBeforePairing(new string[0]), "none");
                Assert.Equal("roles.supplierAlone", RolePlan.CheckBeforePairing(new[] { "supplier-print", "print" }), "mixed");
                Assert.Equal("req.unknown", RolePlan.CheckBeforePairing(new[] { "shell" }), "unknown");
                Assert.Null(RolePlan.CheckBeforePairing(RolePlan.ParseList(" Print, whatsapp ")), "ok");
            });

            // ── the data folder ──
            r.Run("data folder: the default is the largest fixed drive that is not the system drive; else under ProgramData", () =>
            {
                Assert.Equal(@"D:\GoldFlowServer", DataFolder.Default(Facts().Drives, @"C:\ProgramData\GOLD FLOW Server").Replace('/', '\\'), "D:");
                Assert.Equal(@"C:\ProgramData\GOLD FLOW Server\data", DataFolder.Default(Facts(freeD: 0).Drives, @"C:\ProgramData\GOLD FLOW Server").Replace('/', '\\'), "no D:");
            });
            r.Run("data folder: local, fixed, not a drive root, not in the install folder, Windows or Program Files; cap 1–100 GB", () =>
            {
                var d = Facts().Drives;
                const string inst = @"C:\Program Files\WindowsApps\GoldFlow.Server_0.2.0.0_x64__abc";
                Func<string, string> v = p => DataFolder.Validate(p, d, inst, @"C:\Windows");
                Assert.Null(v(@"D:\GoldFlowServer"), "D:");
                Assert.Null(v(@"C:\GoldFlowData"), "C: folder");
                Assert.Equal("data.notLocal", v(@"\\nas\share\gf"), "UNC");
                Assert.Equal("data.notLocal", v(@"GoldFlowServer"), "relative");
                Assert.Equal("data.driveRoot", v(@"D:\"), "root");
                Assert.Equal("data.notFixed", v(@"E:\gf"), "removable");
                Assert.Equal("data.noDrive", v(@"Q:\gf"), "no such drive");
                Assert.Equal("data.underInstall", v(inst + @"\data"), "install folder");
                Assert.Equal("data.system", v(@"c:\windows\temp\gf"), "Windows");
                Assert.Equal("data.system", v(@"C:\GoldFlowData\..\Program Files\x"), ".. does not escape the check");
                Assert.Equal("data.cap", DataFolder.CheckCap(101), "101");
                Assert.Equal("data.cap", DataFolder.CheckCap(0), "0");
                Assert.Null(DataFolder.CheckCap(100), "100");
            });

            // ── the pairing code ──
            r.Run("pairing code: read exactly as the site reads it (Crockford, O→0, I/L→1, dashes and spaces dropped)", () =>
            {
                Assert.Equal("7KQ39XMP", PairCode.Normalize("7kq3-9xmp"), "lower case, dash");
                Assert.Equal("01100000", PairCode.Normalize("OIL0 0000"), "O, I, L");
                Assert.Null(PairCode.Normalize("7KQ3-9XM"), "7 characters");
                Assert.Null(PairCode.Normalize("7KQ3-9XMU"), "U is not Crockford");
                Assert.Equal("7KQ3-9XMP", PairCode.Format("7KQ39XMP"), "format");
            });

            // ── DACLs ──
            r.Run("root DACL: protected, inherited by files and folders, SYSTEM + Administrators full, LocalService modify, nobody else", () =>
            {
                var sddl = RootDacl.Sddl(RootDacl.LocalService);
                Assert.True(sddl.StartsWith("D:PAI", StringComparison.Ordinal), "protected, auto-inherited");
                var sd = new RawSecurityDescriptor(sddl);
                Assert.Equal(3, sd.DiscretionaryAcl.Count, "three entries");
                foreach (CommonAce ace in sd.DiscretionaryAcl)
                {
                    Assert.True((ace.AceFlags & AceFlags.ObjectInherit) != 0 && (ace.AceFlags & AceFlags.ContainerInherit) != 0, "OICI " + ace.SecurityIdentifier);
                    Assert.True(ace.AceQualifier == AceQualifier.AccessAllowed, "allow");
                }
                Assert.Null(AclCheck.Evaluate(sddl, RootDacl.Required(RootDacl.LocalService)), "the start check is green on it");
                Assert.True(!sddl.Contains(";WD)") && !sddl.Contains(";BU)") && !sddl.Contains(";AU)"), "no Everyone, Users or Authenticated Users");
                // LocalService may not change the DACL or the owner
                var ls = sd.DiscretionaryAcl.Cast<CommonAce>().First(a => a.SecurityIdentifier == RootDacl.LocalService);
                Assert.True((ls.AccessMask & 0x00040000) == 0 && (ls.AccessMask & 0x00080000) == 0, "no WRITE_DAC / WRITE_OWNER");
            });
            r.Run("root DACL: set on the roots only, by SDDL; no icacls and no tree walk anywhere in the host", () =>
            {
                var src = Path.Combine(Environment.GetEnvironmentVariable("GF_HOST_SRC") ?? Path.Combine("..", "..", "..", "..", "src"));
                if (!Directory.Exists(src)) return;
                foreach (var f in Directory.GetFiles(src, "*.cs", SearchOption.AllDirectories))
                {
                    var t = File.ReadAllText(f);
                    Assert.True(t.IndexOf("icacls", StringComparison.OrdinalIgnoreCase) < 0 || f.EndsWith("AclCheck.cs") || f.EndsWith("RootDacl.cs"), "icacls in " + f);
                    Assert.True(!t.Contains("powershell"), "no PowerShell from the host: " + f);
                }
            });

            if (Environment.OSVersion.Platform == PlatformID.Win32NT)
                r.Run("root DACL (Windows): set once on the root, a file and a folder that were already there inherit it, and the read-back is green", () =>
                {
                    var root = PortableTests.Temp();
                    Directory.CreateDirectory(Path.Combine(root, "logs"));
                    File.WriteAllText(Path.Combine(root, "logs", "old.log"), "x");
                    RootDacl.Apply(root, RootDacl.LocalService);
                    File.WriteAllText(Path.Combine(root, "new.json"), "{}");
                    var findings = AclCheck.CheckTree(root, RootDacl.Required(RootDacl.LocalService));
                    Assert.Equal(0, findings.Count, "findings: " + string.Join("; ", findings));
                    Assert.True(Directory.GetAccessControl(root).AreAccessRulesProtected, "the root is protected");
                    Assert.True(!File.GetAccessControl(Path.Combine(root, "logs", "old.log")).AreAccessRulesProtected, "the child inherits");
                    Assert.True(!new DirectoryInfo(Path.Combine(root, "logs")).GetAccessControl().GetAccessRules(true, false, typeof(System.Security.Principal.SecurityIdentifier)).Cast<FileSystemAccessRule>().Any(), "no explicit entry on a child");
                });

            // ── the device key ──
            r.Run("device key: the CNG public blob becomes the P-256 SPKI the site parses", () =>
            {
                var blob = new byte[72];
                BitConverter.GetBytes(DeviceKey.P256PublicMagic).CopyTo(blob, 0);
                BitConverter.GetBytes(32).CopyTo(blob, 4);
                for (var i = 8; i < 72; i++) blob[i] = (byte)i;
                var spki = DeviceKey.SpkiFromEccPublicBlob(blob);
                Assert.Equal(91, spki.Length, "length");
                Assert.Equal("3059301306072a8648ce3d025550001a8648ce3d030107034200", BitConverter.ToString(spki, 0, 26).Replace("-", "").ToLowerInvariant(), "prefix");
                Assert.Equal((byte)4, spki[26], "uncompressed point");
                Assert.Equal((byte)8, spki[27], "X starts");
                var bad = (byte[])blob.Clone();
                bad[0] = 0;
                var threw = false;
                try { DeviceKey.SpkiFromEccPublicBlob(bad); } catch (ArgumentException) { threw = true; }
                Assert.True(threw, "another key type is refused");
            });
            r.Run("device key: only SYSTEM, Administrators and the service account; the token message is the site's", () =>
            {
                var sd = new RawSecurityDescriptor(DeviceKey.KeySddl(RootDacl.LocalService));
                Assert.Equal(3, sd.DiscretionaryAcl.Count, "three entries");
                Assert.Equal("gold-flow-server/token\nS1\nN1", Encoding.UTF8.GetString(DeviceKey.TokenMessage("S1", "N1")), "message");
            });

            // ── the files the setup writes ──
            r.Run("config: core.json has only the ticked roles' modules, no BOM, valid JSON; no data folder without a role that keeps data", () =>
            {
                var c = new SetupChoice { Roles = new List<string> { "whatsapp" }, DataDir = @"D:\GoldFlowServer" };
                var core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.Equal("whatsapp", string.Join(",", Json.Strings(core, "modules")), "modules");
                Assert.Equal("whatsapp", string.Join(",", Json.Strings(core, "roles")), "roles");
                Assert.True(core["dataDir"] == null, "no data folder");
                c.Roles = new List<string> { "print" };
                c.NetworkPrinterSearch = false;
                core = Json.ParseObject(SetupRun.CoreJson(c, "plant"));
                Assert.Equal(@"D:\GoldFlowServer", Json.Str(core, "dataDir"), "data folder");
                Assert.Equal(false, (bool)Json.Obj(Json.Obj(core, "settings"), "printers")["network"], "network search off by default");
                var dir = PortableTests.Temp();
                var file = Path.Combine(dir, "core.json");
                ConfigFile.Write(file, SetupRun.CoreJson(c, "plant"));
                Assert.True(!ConfigFile.HasBom(File.ReadAllBytes(file)), "no BOM");
                var server = Json.ParseObject(SetupRun.ServerJson(new PairResult { ServerId = "s1", Kind = "plant", Profile = "print-only", PlantName = "אות הזהב" }, "https://x.test/", DateTimeOffset.Now));
                Assert.Equal("https://x.test", Json.Str(server, "site"), "site");
                Assert.True(!server.Keys.Any(k => k.IndexOf("token", StringComparison.OrdinalIgnoreCase) >= 0 || k == "code"), "nothing secret");
            });
            r.Run("files: nothing is written under the program folder; the data folder may not be inside it", () =>
            {
                var prog = PortableTests.Temp();
                ConfigFile.ForbiddenRoot = prog;
                try
                {
                    var threw = false;
                    try { ConfigFile.Write(Path.Combine(prog, "config", "core.json"), "{}"); } catch (InvalidOperationException) { threw = true; }
                    Assert.True(threw, "write under the program folder refused");
                    Assert.True(!File.Exists(Path.Combine(prog, "config", "core.json")), "nothing written");
                    ConfigFile.Write(Path.Combine(PortableTests.Temp(), "ok.json"), "{}");
                }
                finally { ConfigFile.ForbiddenRoot = null; }
                var refused = false;
                try { HostOptions.Parse(new[] { "service", "--data-dir", Path.Combine(prog, "data") }, prog); } catch (ArgumentException) { refused = true; }
                Assert.True(refused, "data folder inside the program folder");
            });
            r.Run("layout: the MSIX package (app\\ and runtime\\ next to the exe, no junction) is found by itself", () =>
            {
                var prog = PortableTests.Temp();
                var o = HostOptions.Parse(new string[0], prog, k => k == "ProgramData" ? Path.Combine(PortableTests.Temp(), "pd") : null, f => f == Path.Combine(prog, "app", "core.mjs"));
                Assert.True(o.Packaged, "packaged");
                Assert.Equal(Path.Combine(prog, "app"), o.AppDir, "app");
                Assert.Equal(Path.Combine(prog, "runtime", "node.exe"), o.NodePath, "node");
                var classic = HostOptions.Parse(new string[0], prog, k => null, f => false);
                Assert.True(!classic.Packaged, "classic");
                Assert.Equal(Path.Combine(prog, "current", "app"), classic.AppDir, "classic app");
            });

            // ── the self-test ──
            r.Run("self-test: green, in Hebrew, readable; JSON for machines", () =>
            {
                var o = SetupFolder(new[] { "print", "whatsapp" });
                T.Lang = "he";
                var lines = SelfTest.Run(o, Env(new[] { "print", "whatsapp" }));
                Assert.True(!SelfTest.AnyRed(lines), "no red: " + SelfTest.Format(lines));
                var text = SelfTest.Format(lines);
                Assert.Contains("✔ תקין", text, "Hebrew mark");
                Assert.Contains("סיכום: הכל תקין.", text, "summary");
                Assert.Contains("תחנת הדפסה", text, "role names in Hebrew");
                var j = Json.ParseObject(SelfTest.ToJson(lines));
                Assert.Equal(false, (bool)j["red"], "json red");
                // stage 9 compiles the print module in: a printing station has every module it asks for (green, nothing "later")
                Assert.True(lines.Any(l => l.Id == "modules" && l.Level == Level.Green), "every module of print + whatsapp is in this version: " + SelfTest.Format(lines));
                Assert.True(SelfTest.CompiledModules.Contains("print"), "the print module is compiled in");
            });
            r.Run("self-test: red and blocking when the service is missing, sees other settings, or a config has a BOM", () =>
            {
                var o = SetupFolder(new[] { "whatsapp" });
                var env = Env(new[] { "whatsapp" });
                env.ServiceStatus = () => null;
                Assert.True(SelfTest.Run(o, env).Any(l => l.Id == "service" && l.Level == Level.Red && l.Blocking), "service missing");
                env = Env(new[] { "print" });
                Assert.True(SelfTest.Run(o, env).Any(l => l.Id == "pipe" && l.Level == Level.Red && l.Blocking), "the service reads other roles (a virtualized copy)");
                File.WriteAllBytes(Path.Combine(o.ConfigDir, "extra.json"), new byte[] { 0xEF, 0xBB, 0xBF, (byte)'{', (byte)'}' });
                Assert.True(SelfTest.Run(o, Env(new[] { "whatsapp" })).Any(l => l.Id == "config" && l.Level == Level.Red), "BOM");
            });
            r.Run("self-test: red on an empty DACL, on a disconnected computer, and without the setup", () =>
            {
                var o = SetupFolder(new[] { "whatsapp" });
                var env = Env(new[] { "whatsapp" });
                env.Acl = root => new List<AclFinding> { new AclFinding { Path = root, Problem = "empty DACL" } };
                Assert.True(SelfTest.Run(o, env).Any(l => l.Id == "acl" && l.Level == Level.Red), "acl");
                env = Env(new[] { "whatsapp" });
                env.Token = (s, c) => { throw new SiteException("site.revoked", "revoked", 401); };
                var site = SelfTest.Run(o, env).First(l => l.Id == "site");
                Assert.True(site.Level == Level.Red && site.Fix.StartsWith(T.S("fix.repair", "").Substring(0, 8), StringComparison.Ordinal), "revoked: make a new code");
                Assert.Contains("/manage?tab=servers", site.Fix, "revoked: the link to the page that makes the code (QA 14.12)");
                Assert.False(site.Text.Contains("{0}"), "revoked: no empty slot in the line");
                var empty = HostOptions.Parse(new[] { "selftest", "--data-dir", PortableTests.Temp() }, PortableTests.Temp());
                Assert.True(SelfTest.Run(empty, Env(new string[0])).Any(l => l.Id == "setup" && l.Level == Level.Red), "no setup");
            });
            r.Run("self-test: the clock more than 2 minutes off the site is yellow, and printers are looked at only under a printing role", () =>
            {
                var o = SetupFolder(new[] { "whatsapp" });
                var env = Env(new[] { "whatsapp" });
                env.Token = (s, c) => { c.LastDate = DateTimeOffset.UtcNow.AddMinutes(-5); return 3600; };
                var asked = false;
                env.Printers = () => { asked = true; return 0; };
                var lines = SelfTest.Run(o, env);
                Assert.True(lines.Any(l => l.Id == "clock" && l.Level == Level.Yellow), "clock");
                Assert.True(!asked && !lines.Any(l => l.Id == "printers"), "no printer search without a printing role");
            });
            r.Run("self-test: the compiled modules are the core's (app/src/modules.mjs)", () =>
            {
                var mjs = Path.Combine(Environment.GetEnvironmentVariable("GF_HOST_SRC") ?? Path.Combine("..", "..", "..", "..", "src"), "..", "..", "app", "src", "modules.mjs");
                if (!File.Exists(mjs)) return;
                Assert.Contains("export const MODULES = [" + string.Join(", ", SelfTest.CompiledModules.Select(m => "\"" + m + "\"")) + "];", File.ReadAllText(mjs), "MODULES");
            });

            // ── the WhatsApp code to scan (the owner 2.12) ──
            r.Run("qr: the core's squares reach the pipe, a new code replaces the old, null clears it, a broken line is dropped", () =>
            {
                var core = new NodeCore(HostOptions.Parse(new[] { "service", "--data-dir", PortableTests.Temp() }, PortableTests.Temp()), null, null);
                Assert.Equal("{\"t\":\"qr\",\"modules\":{}}", core.QrJson(), "nothing yet");
                core.OnLine("{\"t\":\"qr\",\"module\":\"whatsapp\",\"size\":2,\"rows\":[\"10\",\"01\"]}");
                Assert.Equal("10,01", string.Join(",", QrView.Rows(core.QrJson(), "whatsapp")), "shown");
                core.OnLine("{\"t\":\"qr\",\"module\":\"whatsapp\",\"size\":2,\"rows\":[\"11\",\"00\"]}");
                Assert.Equal("11,00", string.Join(",", QrView.Rows(core.QrJson(), "whatsapp")), "replaced");
                core.OnLine("{\"t\":\"qr\",\"module\":\"whatsapp\",");
                Assert.Equal("11,00", string.Join(",", QrView.Rows(core.QrJson(), "whatsapp")), "a broken line changes nothing");
                core.OnLine("{\"t\":\"qr\",\"module\":\"whatsapp\",\"size\":0,\"rows\":null}");
                Assert.Null(QrView.Rows(core.QrJson(), "whatsapp"), "linked: gone");
                core.OnLine("{\"t\":\"state\",\"core\":{}}");
                Assert.Equal("{\"t\":\"state\",\"core\":{}}", core.LatestState, "state lines still kept");
            });
            r.Run("qr: the pipe's qr verb answers the codes; rows that are not a square of 0/1 are not drawn", () =>
            {
                var h = new StatusHandler(() => "{}", v => { throw new Exception("refused " + v); }, () => "{\"t\":\"qr\",\"modules\":{\"whatsapp\":{\"rows\":[\"1\"]}}}");
                Assert.Equal("1", string.Join(",", QrView.Rows(h.Handle("qr"), "whatsapp")), "verb");
                Assert.Null(QrView.Rows("{\"t\":\"qr\",\"modules\":{\"whatsapp\":{\"rows\":[\"10\",\"1\"]}}}", "whatsapp"), "not square");
                Assert.Null(QrView.Rows("{\"t\":\"qr\",\"modules\":{\"whatsapp\":{\"rows\":[\"1x\",\"10\"]}}}", "whatsapp"), "not 0/1");
                Assert.Null(QrView.Rows("nonsense", "whatsapp"), "not JSON");
            });
            r.Run("qr: drawn with a 4-square white border and whole pixels per square, big enough to scan", () =>
            {
                var rows = new[] { "101", "010", "101" };
                var px = QrView.Pixels(rows, 3);
                Assert.Equal(33, px.GetLength(0), "(3 + 8) × 3");
                Assert.True(!px[0, 0] && !px[11, 11], "quiet zone white");
                Assert.True(px[12, 12] && px[14, 14] && !px[12, 15] && px[15, 15], "first square dark, the one beside it light, the middle dark");
                Assert.Equal(6, QrView.Scale(57, 400), "a WhatsApp-sized code in 400 px");
                Assert.True(QrView.Scale(200, 100) >= 3, "never under 3 px a square");
                Assert.True(QrView.Wanted(new[] { "print", "whatsapp" }) && !QrView.Wanted(new[] { "print" }), "the setup's last page waits only with WhatsApp");
            });

            // ── the site ──
            r.Run("site: HTTPS only; plain http only on this computer (the CI stand-in)", () =>
            {
                Assert.Null(SiteClient.CheckSite("https://gold-mes.vercel.app"), "https");
                Assert.Null(SiteClient.CheckSite("http://127.0.0.1:8123"), "loopback");
                Assert.Equal("site.https", SiteClient.CheckSite("http://gold-mes.vercel.app"), "http");
                Assert.Equal("site.bad", SiteClient.CheckSite("https://user:pw@x.test"), "user info");
                Assert.Equal("site.bad", SiteClient.CheckSite("ftp:/x"), "nonsense");
            });
            r.Run("site: pairing reads the site's answer; a wrong code and a revoked computer are said as such", () =>
            {
                var port = 18000 + new Random().Next(2000);
                using (var l = new HttpListener())
                {
                    l.Prefixes.Add("http://127.0.0.1:" + port + "/");
                    l.Start();
                    var answers = new Queue<KeyValuePair<int, string>>();
                    answers.Enqueue(new KeyValuePair<int, string>(200, "{\"ok\":true,\"serverId\":\"s1\",\"plantName\":\"אות הזהב\",\"kind\":\"plant\",\"profile\":\"print-only\",\"suggestedModules\":[\"print\"]}"));
                    answers.Enqueue(new KeyValuePair<int, string>(400, "{\"ok\":false,\"error\":\"invalid or expired code\"}"));
                    answers.Enqueue(new KeyValuePair<int, string>(401, "{\"ok\":false,\"error\":\"revoked\",\"revoked\":true}"));
                    string lastBody = null;
                    var t = new Thread(() =>
                    {
                        for (var i = 0; i < 3; i++)
                        {
                            var ctx = l.GetContext();
                            using (var rd = new StreamReader(ctx.Request.InputStream)) lastBody = rd.ReadToEnd();
                            var a = answers.Dequeue();
                            ctx.Response.StatusCode = a.Key;
                            var bytes = Encoding.UTF8.GetBytes(a.Value);
                            ctx.Response.OutputStream.Write(bytes, 0, bytes.Length);
                            ctx.Response.Close();
                        }
                    }) { IsBackground = true };
                    t.Start();
                    var c = new SiteClient("http://127.0.0.1:" + port);
                    var p = c.Pair("7KQ3-9XMP", "PK", "PC1", "Windows", "0.2.0");
                    Assert.Equal("s1", p.ServerId, "server id");
                    Assert.Equal("אות הזהב", p.PlantName, "plant");
                    Assert.Contains("\"code\":\"7KQ3-9XMP\"", lastBody, "the code is sent");
                    Assert.Contains("\"publicKey\":\"PK\"", lastBody, "the public key is sent");
                    var key = "";
                    try { c.Pair("7KQ3-9XMP", "PK", "PC1", "Windows", "0.2.0"); } catch (SiteException e) { key = e.Key; }
                    Assert.Equal("pair.invalid", key, "wrong code");
                    try { c.Token("s1", m => "sig"); } catch (SiteException e) { key = e.Key; }
                    Assert.Equal("site.revoked", key, "revoked");
                    t.Join(5000);
                }
            });
        }

        /// <summary>a data root with a saved setup for these roles</summary>
        static HostOptions SetupFolder(string[] roles)
        {
            var root = PortableTests.Temp();
            var data = PortableTests.Temp();
            var o = HostOptions.Parse(new[] { "selftest", "--data-dir", root }, PortableTests.Temp());
            var c = new SetupChoice { Roles = roles.ToList(), DataDir = data };
            ConfigFile.Write(SetupRun.SetupFile(o), SetupRun.SetupJson(c, "plant", DateTimeOffset.Now));
            ConfigFile.Write(SetupRun.CoreFile(o), SetupRun.CoreJson(c, "plant"));
            ConfigFile.Write(SetupRun.ServerFile(o), SetupRun.ServerJson(new PairResult { ServerId = "s1", Kind = "plant", Profile = "gold-server", PlantName = "אות הזהב" }, "https://x.test", DateTimeOffset.Now));
            return o;
        }

        static SelfTestEnv Env(string[] serviceRoles)
        {
            return new SelfTestEnv
            {
                ServiceStatus = () => "Running",
                PipeState = () => "{\"t\":\"state\",\"host\":{},\"core\":{\"t\":\"state\",\"core\":{\"roles\":" + Json.Array(serviceRoles) + "},\"modules\":{}}}",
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
