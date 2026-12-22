using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using Microsoft.Win32;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// What the time source reads and writes on this computer: the Windows Time service's registry values (under
    /// HKLM\SYSTEM\CurrentControlSet\Services\W32Time; key "" is the service's own key) and the service itself. The real one is
    /// WindowsTimeMachine; the portable tests use a stand-in.
    /// </summary>
    public interface ITimeMachine
    {
        /// <summary>an int (REG_DWORD) or a string (REG_SZ), or null when the value is not there</summary>
        object Get(string key, string name);
        void Set(string key, string name, object value);
        void Delete(string key, string name);
        /// <summary>null = the Windows Time service is not installed; else its status ("Running", "Stopped", …)</summary>
        string ServiceStatus();
        /// <summary>stop (when running) and start, so the service reads its registry again</summary>
        void Restart();
    }

    /// <summary>
    /// "מקור זמן למחשבי המפעל" (the owner 13.12.2026: the plant's computers, the XP entrance kiosk first, take their time from the server
    /// software's computer, not from the former IT person's PC). A tick of the setup on a plant computer, off by default. On:
    ///   • the Windows Time service serves NTP (TimeProviders\NtpServer Enabled = 1), announces itself as a reliable source
    ///     (Config\AnnounceFlags = 5) and starts with Windows (Start = 2);
    ///   • this computer takes its own time from the internet (Parameters Type = NTP, NtpServer = time.windows.com, pool.ntp.org),
    ///     unless it is in a domain (Type = NT5DS): the domain's hierarchy is kept as it is;
    ///   • one inbound firewall rule: UDP 123, the Windows Time service only, the local subnet only, domain and private networks only.
    /// Every value it changes is saved first (config\time-source-before.json), so unticking puts back exactly what was there (a value
    /// that was missing is deleted again) and removes the rule. Nothing else on the computer is touched. Registry and COM, no w32tm,
    /// no netsh, no PowerShell.
    /// </summary>
    public static class TimeSource
    {
        public const string RuleName = "GOLD FLOW Server time source (NTP)";
        public const string Upstream = "time.windows.com,0x9 pool.ntp.org,0x9";
        public const int NtpPort = 123;
        public const int Udp = 17;
        /// <summary>the module id the host reports in hello (src/lib/mes/rules/gold-server.ts SERVER_MODULES "time")</summary>
        public const string Module = "time";

        /// <summary>the values the tick sets, in order: key under W32Time, value name</summary>
        public static readonly string[][] Values =
        {
            new[] { @"TimeProviders\NtpServer", "Enabled" },
            new[] { "Config", "AnnounceFlags" },
            new[] { "Parameters", "Type" },
            new[] { "Parameters", "NtpServer" },
            new[] { "", "Start" },
        };

        public static string BeforeFile(HostOptions o) { return Path.Combine(o.ConfigDir, "time-source-before.json"); }

        public static FirewallRule Rule()
        {
            var windir = Environment.GetEnvironmentVariable("SystemRoot") ?? @"C:\Windows";
            return new FirewallRule
            {
                Name = RuleName,
                Description = "GOLD FLOW Server: the plant's computers take their time from this computer (NTP), local network only",
                Port = NtpPort,
                Protocol = Udp,
                Program = windir.TrimEnd('\\') + @"\System32\svchost.exe",
                Service = "w32time",
                RemoteAddresses = "LocalSubnet",
                Profiles = 1 | 2,
            };
        }

        /// <summary>in a domain the time comes down the domain's hierarchy: the upstream is left as it is</summary>
        public static bool InDomain(ITimeMachine m)
        {
            return string.Equals(m.Get("Parameters", "Type") as string, "NT5DS", StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>the value the tick wants for one entry, or null = leave it as it is</summary>
        public static object Wanted(string key, string name, bool domain)
        {
            if (key == @"TimeProviders\NtpServer" && name == "Enabled") return 1;
            if (key == "Config" && name == "AnnounceFlags") return 5;
            if (key == "" && name == "Start") return 2;
            if (domain) return null;
            if (key == "Parameters" && name == "Type") return "NTP";
            if (key == "Parameters" && name == "NtpServer") return Upstream;
            return null;
        }

        /// <summary>what was there before, as saved: [{key, name, int | str | missing}]</summary>
        public static string BeforeJson(ITimeMachine m, DateTimeOffset at)
        {
            var items = new List<string>();
            foreach (var v in Values)
            {
                var cur = m.Get(v[0], v[1]);
                var b = new StringBuilder("{\"key\":" + Json.Quote(v[0]) + ",\"name\":" + Json.Quote(v[1]));
                if (cur is int) b.Append(",\"int\":").Append(((int)cur).ToString(CultureInfo.InvariantCulture));
                else if (cur is string) b.Append(",\"str\":").Append(Json.Quote((string)cur));
                else b.Append(",\"missing\":true");
                items.Add(b.Append('}').ToString());
            }
            return "{\n  \"comment\": \"The Windows Time values before the setup's time source tick; unticking puts these back.\",\n  \"at\": " +
                Json.Quote(at.ToString("o", CultureInfo.InvariantCulture)) + ",\n  \"values\": [\n    " + string.Join(",\n    ", items) + "\n  ]\n}\n";
        }

        /// <summary>
        /// The tick on or off. Text keys of what was done, for the setup's progress. On twice keeps the first saved state (the real
        /// "before"); off with nothing saved and no rule does nothing.
        /// </summary>
        public static List<string> Apply(HostOptions o, bool on, ITimeMachine m, IFirewall fw)
        {
            var done = new List<string>();
            var file = BeforeFile(o);
            if (on)
            {
                if (m.ServiceStatus() == null) throw new InvalidOperationException("the Windows Time service (W32Time) is not installed");
                if (!File.Exists(file)) ConfigFile.Write(file, BeforeJson(m, DateTimeOffset.Now));
                var domain = InDomain(m);
                foreach (var v in Values)
                {
                    var want = Wanted(v[0], v[1], domain);
                    if (want != null && !Equals(m.Get(v[0], v[1]), want)) m.Set(v[0], v[1], want);
                }
                m.Restart();
                done.Add(domain ? "time.onDomain" : "time.on");
                fw.Set(Rule());
                done.Add("time.ruleOn");
                return done;
            }
            if (File.Exists(file))
            {
                var saved = Json.ParseObject(ConfigFile.Read(file));
                object list;
                if (saved.TryGetValue("values", out list) && list is List<object>)
                    foreach (var item in ((List<object>)list).OfType<Dictionary<string, object>>())
                    {
                        var key = Json.Str(item, "key");
                        var name = Json.Str(item, "name");
                        if (key == null || name == null || !Values.Any(v => v[0] == key && v[1] == name)) continue;
                        object n;
                        if (item.TryGetValue("int", out n) && n is double) m.Set(key, name, (int)(double)n);
                        else if (Json.Str(item, "str") != null) m.Set(key, name, Json.Str(item, "str"));
                        else if (m.Get(key, name) != null) m.Delete(key, name);
                    }
                File.Delete(file);
                if (m.ServiceStatus() != null) m.Restart();
                done.Add("time.off");
            }
            if (fw.Exists(RuleName))
            {
                fw.Remove(RuleName);
                done.Add("time.ruleOff");
            }
            return done;
        }

        /// <summary>
        /// The time source as it is now: "running" (the service runs and serves NTP, and the rule is there), else "failed" with why
        /// (service / ntp-server / firewall). A firewall that cannot be read here (the service is not an administrator) is not counted.
        /// </summary>
        public static KeyValuePair<string, string> State(ITimeMachine m, IFirewall fw)
        {
            var status = m.ServiceStatus();
            if (status != "Running") return new KeyValuePair<string, string>("failed", "service");
            if (!Equals(m.Get(@"TimeProviders\NtpServer", "Enabled"), 1)) return new KeyValuePair<string, string>("failed", "ntp-server");
            try
            {
                if (!fw.Exists(RuleName)) return new KeyValuePair<string, string>("failed", "firewall");
            }
            catch (Exception) { }
            return new KeyValuePair<string, string>("running", null);
        }
    }

    /// <summary>
    /// This computer's clock against the site (the self-test, the owner 13.12: red when the time source is more than 2 seconds off). The site
    /// answers its own time in milliseconds (/api/server/time); the offset is taken from the sample with the shortest round trip, and its
    /// uncertainty is half that round trip.
    /// </summary>
    public static class ClockCheck
    {
        public const double TimeSourceMaxSeconds = 2.0;
        public const double OtherMaxSeconds = 120.0;

        public struct Sample
        {
            /// <summary>this computer's clock just before the request and just after the answer</summary>
            public DateTimeOffset Before, After;
            /// <summary>the site's clock, in ms since 1970 (UTC)</summary>
            public long SiteMs;
        }

        /// <summary>site minus this computer, in seconds, and its uncertainty (half the shortest round trip); null without a sample</summary>
        public static KeyValuePair<double, double>? Offset(IList<Sample> samples)
        {
            if (samples == null || samples.Count == 0) return null;
            var best = samples.OrderBy(s => (s.After - s.Before).TotalMilliseconds).First();
            var rtt = Math.Max(0, (best.After - best.Before).TotalMilliseconds);
            var mid = best.Before.ToUnixTimeMilliseconds() + rtt / 2;
            return new KeyValuePair<double, double>((best.SiteMs - mid) / 1000.0, rtt / 2000.0);
        }

        /// <summary>more than the limit off even after the uncertainty is taken off</summary>
        public static bool Off(double offsetSeconds, double uncertaintySeconds, double limitSeconds)
        {
            return Math.Abs(offsetSeconds) - uncertaintySeconds > limitSeconds;
        }
    }

    /// <summary>The real Windows Time service: the registry and the Service Control Manager. Writing needs an administrator.</summary>
    public sealed class WindowsTimeMachine : ITimeMachine
    {
        const string Root = @"SYSTEM\CurrentControlSet\Services\W32Time";

        static string Path(string key) { return string.IsNullOrEmpty(key) ? Root : Root + "\\" + key; }

        public object Get(string key, string name)
        {
            using (var k = Registry.LocalMachine.OpenSubKey(Path(key), false))
            {
                if (k == null) return null;
                var v = k.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                return v is int || v is string ? v : null;
            }
        }

        public void Set(string key, string name, object value)
        {
            // the start type goes through the Service Control Manager (it keeps its own copy; the registry alone waits for a restart)
            if (string.IsNullOrEmpty(key) && name == "Start" && value is int) { SetStart((uint)(int)value); return; }
            using (var k = Registry.LocalMachine.CreateSubKey(Path(key), true))
            {
                if (value is int) k.SetValue(name, (int)value, RegistryValueKind.DWord);
                else k.SetValue(name, (string)value, RegistryValueKind.String);
            }
        }

        public void Delete(string key, string name)
        {
            using (var k = Registry.LocalMachine.OpenSubKey(Path(key), true))
                if (k != null) k.DeleteValue(name, false);
        }

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr OpenSCManager(string machine, string database, uint access);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern IntPtr OpenService(IntPtr scm, string name, uint access);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool ChangeServiceConfig(IntPtr service, uint type, uint start, uint error, string binary, string group, IntPtr tag, string dependencies, string account, IntPtr password, string display);
        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CloseServiceHandle(IntPtr h);

        const uint ScManagerConnect = 0x0001;
        const uint ServiceChangeConfig = 0x0002;
        const uint NoChange = 0xFFFFFFFF;

        static void SetStart(uint start)
        {
            var scm = OpenSCManager(null, null, ScManagerConnect);
            if (scm == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                var svc = OpenService(scm, "W32Time", ServiceChangeConfig);
                if (svc == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                try
                {
                    if (!ChangeServiceConfig(svc, NoChange, start, NoChange, null, null, IntPtr.Zero, null, null, IntPtr.Zero, null)) throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                finally { CloseServiceHandle(svc); }
            }
            finally { CloseServiceHandle(scm); }
        }

        public string ServiceStatus()
        {
            try { using (var sc = new ServiceController("W32Time")) return sc.Status.ToString(); }
            catch (InvalidOperationException) { return null; }
        }

        public void Restart()
        {
            using (var sc = new ServiceController("W32Time"))
            {
                if (sc.Status != ServiceControllerStatus.Stopped)
                {
                    if (sc.Status != ServiceControllerStatus.StopPending) sc.Stop();
                    sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
                }
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
            }
        }
    }
}
