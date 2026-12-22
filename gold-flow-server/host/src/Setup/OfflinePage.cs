using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// The offline page's sign-in code (stage 18, offline 7a; docs/specs/gold-flow-server.md §9, §12). The admin types it once in the
    /// setup; only a PBKDF2-SHA256 hash of it is kept, sealed with DPAPI in secrets\offline.bin (the same box as the WhatsApp key), and
    /// handed by the host to the offline module only, in memory. The code itself is never written, logged or sent to the site; it is the
    /// plant's offline code, never the site password (per-worker PINs come with 7b, stage 19, and its migration).
    /// app/src/offline-page.mjs checks it; the two hold one vector equal (host/tests, test/offline.test.mjs).
    /// </summary>
    public static class OfflineAccess
    {
        public const int Iterations = 210000;
        public static readonly Regex CodeRule = new Regex("^[0-9]{6,12}$");

        public static bool ValidCode(string code) { return code != null && CodeRule.IsMatch(code); }

        public static string SecretFile(HostOptions o) { return Path.Combine(o.DataDir, "secrets", "offline.bin"); }

        public static byte[] Hash(string code, byte[] salt, int iterations)
        {
            using (var kdf = new Rfc2898DeriveBytes(Encoding.UTF8.GetBytes(code), salt, iterations, HashAlgorithmName.SHA256))
                return kdf.GetBytes(32);
        }

        /// <summary>the value the module gets: {"alg":"pbkdf2-sha256","iter":…,"salt":…,"hash":…}; a new random salt every time</summary>
        public static string Make(string code, byte[] salt = null, int iterations = Iterations)
        {
            if (!ValidCode(code)) throw new ArgumentException("the offline code is 6 to 12 digits");
            if (salt == null)
            {
                salt = new byte[16];
                using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(salt);
            }
            return "{\"alg\":\"pbkdf2-sha256\",\"iter\":" + iterations + ",\"salt\":" + Json.Quote(Convert.ToBase64String(salt)) + ",\"hash\":" + Json.Quote(Convert.ToBase64String(Hash(code, salt, iterations))) + "}";
        }

        public static void Seal(HostOptions o, ISecretBox box, string code)
        {
            var f = SecretFile(o);
            if (ConfigFile.ForbiddenRoot != null && HostOptions.Inside(f, ConfigFile.ForbiddenRoot)) throw new InvalidOperationException("the secret may not go under the program folder");
            Directory.CreateDirectory(Path.GetDirectoryName(f));
            File.WriteAllBytes(f, box.Protect(Encoding.UTF8.GetBytes(Make(code))));
        }

        public static bool Sealed(HostOptions o) { return File.Exists(SecretFile(o)); }

        /// <summary>the sealed value, or null when there is none</summary>
        public static string Load(HostOptions o, ISecretBox box)
        {
            var f = SecretFile(o);
            if (!File.Exists(f)) return null;
            return Encoding.UTF8.GetString(box.Unprotect(File.ReadAllBytes(f)));
        }

        public static void Remove(HostOptions o)
        {
            var f = SecretFile(o);
            if (File.Exists(f)) File.Delete(f);
        }
    }

    /// <summary>One inbound rule of the Windows firewall, as the offline page needs it.</summary>
    public sealed class FirewallRule
    {
        public string Name;
        public string Description;
        public int Port;
        /// <summary>6 TCP (the default: the offline page), 17 UDP (the time source, NTP)</summary>
        public int Protocol = 6;
        /// <summary>the Windows service the rule is for (the time source: "w32time"), or null = any service of the program</summary>
        public string Service;
        /// <summary>the one program the rule lets in: the Node runtime the service starts (it is what listens)</summary>
        public string Program;
        /// <summary>"LocalSubnet": only addresses of the subnets this computer is on</summary>
        public string RemoteAddresses;
        /// <summary>NET_FW_PROFILE2: 1 domain, 2 private, 4 public. Domain and private only: never a public network</summary>
        public int Profiles;
    }

    public interface IFirewall
    {
        bool Exists(string name);
        /// <summary>the rule as given, replacing one of the same name</summary>
        void Set(FirewallRule rule);
        void Remove(string name);
    }

    /// <summary>
    /// The firewall rule of the offline page (the spec's privileged verb `firewall-rule offline-page on|off`, §2 and §9). Off by default:
    /// the installer and the setup add no rule unless the "מצב לא מקוון" tick is on. On: inbound TCP on the page's port only, from the
    /// local subnet only, for the service's node.exe only, on domain and private networks only. Off removes it. Nothing else is touched.
    /// </summary>
    public static class OfflineFirewall
    {
        public const string RuleName = "GOLD FLOW Server offline page";
        public const int DefaultPort = 8787;

        public static FirewallRule Rule(HostOptions o, int port)
        {
            if (port < 1024 || port > 65535) throw new ArgumentException("the offline page's port is 1024 to 65535");
            return new FirewallRule
            {
                Name = RuleName,
                Description = "GOLD FLOW Server: the read-only offline page, local network only (stage 18)",
                Port = port,
                Program = o.NodePath,
                RemoteAddresses = "LocalSubnet",
                Profiles = 1 | 2,
            };
        }

        /// <summary>the rule on (with this port) or off. Text keys of what was done, for the setup's progress</summary>
        public static List<string> Apply(HostOptions o, bool on, int port, IFirewall fw)
        {
            var done = new List<string>();
            if (on)
            {
                fw.Set(Rule(o, port));
                done.Add("offline.ruleOn");
            }
            else if (fw.Exists(RuleName))
            {
                fw.Remove(RuleName);
                done.Add("offline.ruleOff");
            }
            return done;
        }
    }

    /// <summary>
    /// The real firewall, through its own COM API (HNetCfg.FwPolicy2, the one Windows Defender Firewall exposes): no netsh, no
    /// PowerShell, no command line. Needs an administrator (the setup and the firewall-rule command are elevated).
    /// </summary>
    public sealed class WindowsFirewall : IFirewall
    {
        const int Inbound = 1;
        const int Tcp = 6;
        const int Allow = 1;

        static object Com(string progId)
        {
            var t = Type.GetTypeFromProgID(progId, true);
            return Activator.CreateInstance(t);
        }

        static object Get(object o, string name) { return o.GetType().InvokeMember(name, BindingFlags.GetProperty, null, o, null); }
        static void Put(object o, string name, object v) { o.GetType().InvokeMember(name, BindingFlags.SetProperty, null, o, new[] { v }); }
        static object Call(object o, string name, params object[] args) { return o.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, o, args); }

        static object Rules() { return Get(Com("HNetCfg.FwPolicy2"), "Rules"); }

        public bool Exists(string name)
        {
            try
            {
                return Call(Rules(), "Item", name) != null;
            }
            catch (TargetInvocationException)
            {
                return false;
            }
        }

        public void Set(FirewallRule r)
        {
            var rules = Rules();
            while (Exists(r.Name)) Call(rules, "Remove", r.Name);
            var rule = Com("HNetCfg.FWRule");
            Put(rule, "Name", r.Name);
            Put(rule, "Description", r.Description);
            Put(rule, "ApplicationName", r.Program);
            if (!string.IsNullOrEmpty(r.Service)) Put(rule, "ServiceName", r.Service);
            Put(rule, "Protocol", r.Protocol == 17 ? 17 : Tcp);
            Put(rule, "LocalPorts", r.Port.ToString(System.Globalization.CultureInfo.InvariantCulture));
            Put(rule, "RemoteAddresses", r.RemoteAddresses);
            Put(rule, "Direction", Inbound);
            Put(rule, "Profiles", r.Profiles);
            Put(rule, "Action", Allow);
            Put(rule, "Grouping", "GOLD FLOW Server");
            Put(rule, "Enabled", true);
            Call(rules, "Add", rule);
        }

        public void Remove(string name)
        {
            var rules = Rules();
            while (Exists(name)) Call(rules, "Remove", name);
        }
    }
}
