using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

namespace GoldFlow.Server.Tests
{
    /// <summary>Tests with no Windows API: they run on any machine (and on mono), and on the Windows CI job too.</summary>
    public static class PortableTests
    {
        static readonly SecurityIdentifier ServiceSid = new SecurityIdentifier("S-1-5-80-1234567890-1234567890-1234567890-1234567890-1234567890");
        static readonly SecurityIdentifier[] Required = { AclCheck.LocalSystem, AclCheck.Administrators, ServiceSid };
        const string Full = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;S-1-5-80-1234567890-1234567890-1234567890-1234567890-1234567890)";

        public static void All(Runner r)
        {
            r.Run("DACL: SYSTEM, Administrators and the service SID allowed: green", () =>
                Assert.Null(AclCheck.Evaluate(Full, Required), "problem"));

            r.Run("DACL: an empty DACL (the icacls /T accident of 1.12) is red", () =>
                Assert.Contains("empty DACL", AclCheck.Evaluate(new RawSecurityDescriptor(ControlFlags.DiscretionaryAclPresent | ControlFlags.SelfRelative, null, null, null, new RawAcl(GenericAcl.AclRevision, 0)), Required), "problem"));

            r.Run("DACL: no DACL at all (everyone full access) is red", () =>
                Assert.Contains("no DACL", AclCheck.Evaluate(new RawSecurityDescriptor(ControlFlags.SelfRelative, null, null, null, null), Required), "problem"));

            r.Run("DACL: a missing service SID is red and names the SID", () =>
            {
                var p = AclCheck.Evaluate("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)", Required);
                Assert.Contains("missing", p, "problem");
                Assert.Contains(ServiceSid.Value, p, "problem");
            });

            r.Run("DACL: an inherit-only or a deny entry does not count as the SID being allowed", () =>
            {
                Assert.Contains("missing", AclCheck.Evaluate("D:P(A;OICI;FA;;;SY)(A;OICIIO;FA;;;BA)(A;;FA;;;" + ServiceSid.Value + ")", Required), "inherit-only BA");
                Assert.Contains("missing", AclCheck.Evaluate("D:P(A;;FA;;;SY)(D;;FA;;;BA)(A;;FA;;;" + ServiceSid.Value + ")", Required), "deny BA");
            });

            r.Run("config: written as UTF-8 without a BOM, even from text that starts with one; replaced whole", () =>
            {
                var dir = Temp();
                var file = Path.Combine(dir, "core.json");
                ConfigFile.Write(file, "\uFEFF{\"name\":\"שרת\"}\n");
                var bytes = File.ReadAllBytes(file);
                Assert.True(!ConfigFile.HasBom(bytes), "no BOM on disk");
                Assert.Equal((byte)'{', bytes[0], "first byte");
                ConfigFile.Write(file, "{\"n\":2}\n");
                Assert.Equal("{\"n\":2}\n", File.ReadAllText(file), "replaced");
                Assert.True(!File.Exists(file + ".tmp"), "no temp file left");
            });

            r.Run("config: a reader strips one BOM or two", () =>
            {
                var dir = Temp();
                var file = Path.Combine(dir, "bom.json");
                File.WriteAllBytes(file, new byte[] { 0xEF, 0xBB, 0xBF, 0xEF, 0xBB, 0xBF, (byte)'{', (byte)'}' });
                Assert.True(ConfigFile.HasBom(File.ReadAllBytes(file)), "the file has a BOM");
                Assert.Equal("{}", ConfigFile.Read(file), "read without BOMs");
            });

            r.Run("start check: a config file with a BOM is a red line", () =>
            {
                var o = HostOptions.Parse(new[] { "console", "--data-dir", Temp() }, Temp());
                Directory.CreateDirectory(o.ConfigDir);
                File.WriteAllBytes(Path.Combine(o.ConfigDir, "core.json"), new byte[] { 0xEF, 0xBB, 0xBF, (byte)'{', (byte)'}' });
                File.WriteAllText(Path.Combine(o.ConfigDir, "host.json"), "{}");
                var bomLines = HostRuntime.StartCheck(o, ServiceSid).FindAll(l => l.StartsWith("BOM ", StringComparison.Ordinal));
                Assert.Equal(1, bomLines.Count, "BOM lines");
                Assert.Contains("core.json", bomLines[0], "the file named");
            });

            r.Run("pipe vocabulary: ping and state answer; anything else is refused, logged, and runs nothing", () =>
            {
                var refusedVerbs = new System.Collections.Generic.List<string>();
                var h = new StatusHandler(() => "{\"t\":\"state\"}", v => refusedVerbs.Add(v));
                Assert.Equal("{\"pong\":true}", h.Handle("ping"), "ping");
                Assert.Equal("{\"t\":\"state\"}", h.Handle(" state \r"), "state");
                var no = h.Handle("run C:\\Windows\\System32\\cmd.exe /c whoami");
                Assert.Contains("unknown verb", no, "refused");
                Assert.Contains("\"verbs\":[\"ping\",\"state\",\"qr\"]", no, "the vocabulary shown");
                Assert.Equal(1, refusedVerbs.Count, "logged once");
            });

            r.Run("JSON quoting: quotes, backslashes, control characters and line separators are escaped", () =>
            {
                Assert.Equal("\"a\\\"b\\\\c\\nd\\u0001\\u2028\"", Json.Quote("a\"b\\c\nd\u0001\u2028"), "quoted");
                Assert.Equal("null", Json.Quote(null), "null");
            });

            r.Run("options: the installed layout by default; flags override; an unknown flag is refused", () =>
            {
                var o = HostOptions.Parse(new string[0], @"C:\Program Files\GOLD FLOW Server\", n => n == "ProgramData" ? @"C:\ProgramData" : null);
                Assert.Equal("service", o.Command, "command");
                Assert.Equal("GoldFlowServer", o.PipeName, "pipe");
                Assert.Contains(Path.Combine("current", "app"), o.AppDir, "app dir");
                Assert.Contains(Path.Combine("current", "runtime", "node.exe"), o.NodePath, "node");
                Assert.Contains("GOLD FLOW Server", o.DataDir, "data dir");
                var p = HostOptions.Parse(new[] { "console", "--pipe", "x", "--data-dir", "D" }, "E");
                Assert.Equal("x", p.PipeName, "pipe flag");
                Assert.Equal("D", p.DataDir, "data flag");
                var threw = false;
                try { HostOptions.Parse(new[] { "--run-script", "x" }, "E"); } catch (ArgumentException) { threw = true; }
                Assert.True(threw, "unknown flag refused");
            });

            r.Run("host log line: the core's format, one line, local time with offset", () =>
            {
                var line = HostLog.Line(new DateTimeOffset(2026, 12, 1, 10, 0, 0, 123, TimeSpan.FromHours(2)), "INFO", "HOST_START", "a\nb");
                Assert.Equal("2026-12-01T10:00:00.123+02:00 INFO  host  HOST_START  a ⏎ b\n", line, "line");
            });
        }

        public static string Temp()
        {
            var d = Path.Combine(Path.GetTempPath(), "gf-host-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(d);
            return d;
        }
    }
}
