using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text.RegularExpressions;
using System.Threading;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// Tests that need Windows and an administrator: the GitHub Windows runner is both. GF_TEST_NODE is node.exe, GF_TEST_APP_DIR the
    /// esbuild output of gold-flow-server/app (dist), and GF_TEST_HOST_EXE the built GoldFlowServer.exe.
    /// </summary>
    public static class WindowsTests
    {
        internal static string Node { get { return Need("GF_TEST_NODE"); } }

        internal static string Need(string name)
        {
            var v = Environment.GetEnvironmentVariable(name);
            if (string.IsNullOrEmpty(v)) throw new Exception(name + " is not set");
            return v;
        }

        static bool Alive(int pid)
        {
            try
            {
                using (var p = Process.GetProcessById(pid)) return !p.HasExited;
            }
            catch (ArgumentException)
            {
                return false;
            }
            catch (System.ComponentModel.Win32Exception)
            {
                // it exists, we just may not open it
                return true;
            }
        }

        static bool WaitGone(int pid, int ms)
        {
            var until = DateTime.UtcNow.AddMilliseconds(ms);
            while (DateTime.UtcNow < until)
            {
                if (!Alive(pid)) return true;
                Thread.Sleep(100);
            }
            return !Alive(pid);
        }

        static int Int(string json, string pattern, string what)
        {
            var m = Regex.Match(json ?? "", pattern);
            if (!m.Success) throw new Exception(what + " not found in " + json);
            return int.Parse(m.Groups[1].Value);
        }

        /// <summary>A file whose DACL is empty, as icacls /T left them on GOLD-SERVER on 1.12.</summary>
        static void MakeEmptyDacl(string file)
        {
            File.WriteAllText(file, "x");
            var fs = new FileSecurity();
            fs.SetAccessRuleProtection(true, false);
            // add and remove one entry, so the DACL counts as changed and is written, empty
            var rule = new FileSystemAccessRule(AclCheck.Administrators, FileSystemRights.Read, AccessControlType.Allow);
            fs.AddAccessRule(rule);
            fs.RemoveAccessRule(rule);
            File.SetAccessControl(file, fs);
            var sddl = File.GetAccessControl(file, AccessControlSections.Access).GetSecurityDescriptorSddlForm(AccessControlSections.Access);
            if (!Regex.IsMatch(sddl, "^D:[A-Z]*$")) throw new Exception("could not make an empty DACL for the test: " + sddl);
        }

        /// <summary>Give the file back a normal DACL (we own it), so the temp folder can be removed.</summary>
        static void Repair(string file)
        {
            var fs = new FileSecurity();
            fs.AddAccessRule(new FileSystemAccessRule(AclCheck.Administrators, FileSystemRights.FullControl, AccessControlType.Allow));
            File.SetAccessControl(file, fs);
        }

        /// <summary>A folder with one protected DACL that every child inherits: what the installer will set by SDDL (stage 3).</summary>
        internal static string ProtectedDir(SecurityIdentifier service)
        {
            var dir = PortableTests.Temp();
            var ds = new DirectorySecurity();
            ds.SetAccessRuleProtection(true, false);
            foreach (var sid in new[] { AclCheck.LocalSystem, AclCheck.Administrators, service }.Distinct())
                ds.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(dir, ds);
            return dir;
        }

        public static void All(Runner r)
        {
            var me = WindowsIdentity.GetCurrent().User;
            // to see and end the service's process, which runs as SYSTEM (the runner is an administrator)
            Process.EnterDebugMode();

            r.Run("printer discovery on Windows: WMI and the loaded profiles are read without a script host and without throwing", () =>
            {
                var facts = GoldFlow.Server.Discovery.WindowsPrinterSource.Read();
                var found = GoldFlow.Server.Discovery.LocalPrinters.Build(facts);
                Assert.True(found.All(f => f.Name.Length > 0), "every finding has a name");
                Assert.True(found.Count <= GoldFlow.Server.Discovery.LocalPrinters.Max, "bounded");
                Console.WriteLine("     " + found.Count + " printer(s) here, " + found.Count(f => f.SeenOnlyBy.Length > 0) + " seen only by a user");
            });

            r.Run("DACL, as Windows writes it in SDDL: \"D:\" (empty) and \"D:NO_ACCESS_CONTROL\" (none) are red", () =>
            {
                var required = new[] { AclCheck.LocalSystem, AclCheck.Administrators, me };
                Assert.Contains("empty DACL", AclCheck.Evaluate("D:", required), "empty");
                Assert.Contains("no DACL", AclCheck.Evaluate("D:NO_ACCESS_CONTROL", required), "none");
            });

            r.Run("Job Object: closing it kills the Node child and the child's own child", () =>
            {
                var script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)";
                var psi = new ProcessStartInfo(Node, "-e \"" + script + "\"") { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true };
                var job = new JobObject();
                var parent = Process.Start(psi);
                job.Assign(parent);
                // the grandchild is started after the assignment: it is in the job by inheritance
                var grandchild = int.Parse(parent.StandardOutput.ReadLine().Trim());
                Assert.True(Alive(parent.Id) && Alive(grandchild), "both running");
                job.Dispose();
                Assert.True(WaitGone(parent.Id, 5000), "the child is gone");
                Assert.True(WaitGone(grandchild, 5000), "the grandchild is gone");
            });

            r.Run("pipe ACL: protected; Administrators and the service SID allowed; every network logon denied; nothing else", () =>
            {
                var ps = StatusPipe.BuildSecurity(me);
                Assert.True(ps.AreAccessRulesProtected, "no inherited entries");
                var rules = ps.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<PipeAccessRule>().ToList();
                Assert.Equal(3, rules.Count, "rules");
                Assert.True(rules.Any(x => x.AccessControlType == AccessControlType.Deny && x.IdentityReference.Equals(new SecurityIdentifier(WellKnownSidType.NetworkSid, null))), "network denied");
                Assert.True(rules.Any(x => x.AccessControlType == AccessControlType.Allow && x.IdentityReference.Equals(AclCheck.Administrators)), "administrators");
                Assert.True(rules.Any(x => x.AccessControlType == AccessControlType.Allow && x.IdentityReference.Equals(me)), "service SID");
                Assert.True(!rules.Any(x => x.IdentityReference.Equals(new SecurityIdentifier(WellKnownSidType.WorldSid, null)) || x.IdentityReference.Equals(new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null))), "no Everyone, no Users");
            });

            r.Run("pipe: a real pipe answers state and refuses an unknown verb", () =>
            {
                var name = "GoldFlowServerTest-" + Guid.NewGuid().ToString("N").Substring(0, 8);
                var refused = 0;
                var h = new StatusHandler(() => "{\"t\":\"state\",\"x\":1}", v => refused++);
                using (var pipe = new StatusPipe(name, me, h.Handle, null))
                {
                    pipe.Start();
                    Assert.Equal("{\"t\":\"state\",\"x\":1}", StatusPipe.Query(name, "state"), "state");
                    Assert.Contains("unknown verb", StatusPipe.Query(name, "apply-update 9.9.9"), "refused");
                    Assert.Contains("unknown verb", StatusPipe.Query(name, new string('x', 1000)), "a long request is cut and refused");
                    Assert.Equal("{\"pong\":true}", StatusPipe.Query(name, "ping"), "still serving");
                }
                Assert.Equal(2, refused, "refusals counted");
            });

            r.Run("DACL tree: a protected folder that children inherit is green; a file with an empty DACL is red and named", () =>
            {
                var dir = ProtectedDir(me);
                Directory.CreateDirectory(Path.Combine(dir, "config"));
                File.WriteAllText(Path.Combine(dir, "config", "core.json"), "{}");
                var required = new[] { AclCheck.LocalSystem, AclCheck.Administrators, me };
                Assert.Equal(0, AclCheck.CheckTree(dir, required).Count, "green");
                var bad = Path.Combine(dir, "config", "broken.json");
                MakeEmptyDacl(bad);
                try
                {
                    var findings = AclCheck.CheckTree(dir, required);
                    Assert.Equal(1, findings.Count, "one red line");
                    Assert.Equal(bad, findings[0].Path, "the file");
                    Assert.Contains("empty DACL", findings[0].Problem, "why");
                    var missing = AclCheck.CheckTree(dir, new[] { AclCheck.LocalSystem, AclCheck.Administrators, me, new SecurityIdentifier(WellKnownSidType.NetworkServiceSid, null) });
                    Assert.True(missing.Any(f => f.Problem.Contains("missing")), "a SID not granted is red");
                }
                finally
                {
                    Repair(bad);
                }
            });

            r.Run("Event Log: the source is registered and an entry is written to Application", () =>
            {
                EventLogSink.Register();
                Assert.True(EventLog.SourceExists(EventLogSink.Source), "source exists");
                var marker = "gf-test-" + Guid.NewGuid().ToString("N");
                Assert.True(EventLogSink.Write(EventLogEntryType.Information, EventLogSink.Started, "test entry " + marker), "written");
                Assert.True(FindEvent(marker, EventLogSink.Started, DateTime.Now.AddMinutes(-5)), "read back");
            });

            r.Run("service: installed with sc.exe, it runs the bundled core and its module, reports red on an empty DACL, and its Node tree dies with it", ServiceEndToEnd);
            ErpTests.Windows(r);
        }

        static bool FindEvent(string text, int id, DateTime since)
        {
            for (var tries = 0; tries < 20; tries++)
            {
                using (var log = new EventLog(EventLogSink.LogName))
                {
                    var entries = log.Entries;
                    for (var i = entries.Count - 1; i >= 0 && i >= entries.Count - 500; i--)
                    {
                        var e = entries[i];
                        if (e.TimeGenerated < since) break;
                        if (e.Source == EventLogSink.Source && (int)(e.InstanceId & 0x3FFFFFFF) == id && e.Message.Contains(text)) return true;
                    }
                }
                Thread.Sleep(250);
            }
            return false;
        }

        internal static string Sc(string args)
        {
            var psi = new ProcessStartInfo("sc.exe", args) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
            using (var p = Process.Start(psi))
            {
                var output = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
                p.WaitForExit();
                return "exit " + p.ExitCode + ": " + output;
            }
        }

        internal static string WaitState(string pipe, Func<string, bool> ready, int ms)
        {
            var until = DateTime.UtcNow.AddMilliseconds(ms);
            string last = null;
            while (DateTime.UtcNow < until)
            {
                try
                {
                    last = StatusPipe.Query(pipe, "state", 2000);
                    if (ready(last)) return last;
                }
                catch (Exception e)
                {
                    last = e.Message;
                }
                Thread.Sleep(250);
            }
            throw new Exception("the service never reached the expected state; last answer: " + last);
        }

        static void ServiceEndToEnd()
        {
            var exe = Need("GF_TEST_HOST_EXE");
            var app = Need("GF_TEST_APP_DIR");
            var name = "GoldFlowServerCi";
            var pipe = "GoldFlowServerCi-" + Guid.NewGuid().ToString("N").Substring(0, 8);
            // the service runs as LocalSystem on the runner: its SID is SYSTEM (the virtual account comes with the installer, stage 3)
            var data = ProtectedDir(AclCheck.LocalSystem);
            Directory.CreateDirectory(Path.Combine(data, "config"));
            var bad = Path.Combine(data, "config", "broken.json");
            MakeEmptyDacl(bad);
            Func<string, string> q = s => "\\\"" + s + "\\\"";
            var binPath = q(exe) + " service --service-name " + name + " --pipe " + pipe + " --data-dir " + q(data) + " --app-dir " + q(app) + " --node " + q(Node) + " --restart-first-ms 1000";
            Sc("stop " + name);
            Sc("delete " + name);
            var created = Sc("create " + name + " binPath= \"" + binPath + "\" start= demand");
            Assert.Contains("SUCCESS", created, "sc create");
            var since = DateTime.Now.AddSeconds(-5);
            try
            {
                using (var sc = new ServiceController(name))
                {
                    sc.Start();
                    sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
                    var state = WaitState(pipe, s => Regex.IsMatch(s, "\"heartbeat\":\\{\"state\":\"running\""), 30000);
                    var hostPid = Int(state, "\"host\":\\{[^}]*?\"pid\":(\\d+)", "host pid");
                    var corePid = Int(state, "\"corePid\":(\\d+)", "core pid");
                    var modulePid = Int(state, "\"heartbeat\":\\{[^}]*?\"pid\":(\\d+)", "module pid");
                    Assert.Contains("\"green\":false", state, "the empty DACL turns the check red");
                    Assert.Contains("broken.json", state, "and the state names the file");
                    Assert.True(FindEvent("broken.json", EventLogSink.RedCheck, since), "the red line is in the Event Log");
                    var hostJson = File.ReadAllBytes(Path.Combine(data, "config", "host.json"));
                    Assert.True(!ConfigFile.HasBom(hostJson), "the host wrote its config without a BOM");
                    Assert.True(Directory.GetFiles(Path.Combine(data, "logs"), "core-*.log").Length == 1, "the core logs");

                    // a stop: the core stops its module and exits; nothing is left
                    sc.Stop();
                    sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(40));
                    Assert.True(WaitGone(corePid, 5000), "the core is gone after a stop");
                    Assert.True(WaitGone(modulePid, 5000), "the module is gone after a stop");
                    Assert.True(WaitGone(hostPid, 5000), "the host is gone");

                    // a crash of the host itself: Windows closes the job handle, and the Node tree dies with it
                    sc.Start();
                    sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
                    state = WaitState(pipe, s => Regex.IsMatch(s, "\"heartbeat\":\\{\"state\":\"running\""), 30000);
                    hostPid = Int(state, "\"host\":\\{[^}]*?\"pid\":(\\d+)", "host pid");
                    corePid = Int(state, "\"corePid\":(\\d+)", "core pid");
                    modulePid = Int(state, "\"heartbeat\":\\{[^}]*?\"pid\":(\\d+)", "module pid");
                    using (var host = Process.GetProcessById(hostPid)) host.Kill();
                    Assert.True(WaitGone(corePid, 10000), "the core dies with a killed host");
                    Assert.True(WaitGone(modulePid, 10000), "the module dies with a killed host");
                }
            }
            finally
            {
                Sc("stop " + name);
                Thread.Sleep(1000);
                Console.WriteLine("     " + Sc("delete " + name).Trim());
                Repair(bad);
            }
        }
    }
}
