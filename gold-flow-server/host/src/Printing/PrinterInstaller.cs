using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Printing
{
    /// <summary>One printer the site wants on this server (the print module's &lt;data&gt;\print\wanted.json, from hello's "wanted").</summary>
    public sealed class WantedPrinter
    {
        public string Queue;
        public string Ip;
        /// <summary>the driver the printer has on the computer where the site saw it: a hint, never installed from anywhere but Windows' own store</summary>
        public string Driver;
    }

    /// <summary>What happened to one wanted printer: exists | installed | no-driver | failed, with a short reason.</summary>
    public sealed class InstallOutcome
    {
        public string Queue;
        public string State;
        public string Driver = "";
        public string Why = "";
    }

    /// <summary>Windows' printers as the installer needs them. The real one is WindowsPrinterSystem; the tests use a stand-in.</summary>
    public interface IPrinterSystem
    {
        /// <summary>the machine's print queues (not one user's)</summary>
        ICollection<string> Queues();
        /// <summary>the printer drivers installed now</summary>
        ICollection<string> Drivers();
        /// <summary>install a driver that is already in Windows' own driver store (InstallPrinterDriverFromPackage); null = done, else why not</summary>
        string InstallDriver(string name);
        /// <summary>a Standard TCP/IP port (RAW 9100) to the address, if it is not there yet; null = done, else why not</summary>
        string EnsurePort(string name, string ip);
        /// <summary>a new machine queue; null = done, else why not</summary>
        string AddQueue(string queue, string port, string driver);
    }

    /// <summary>
    /// Installs the plant printers this server is missing (the owner 16.12.2026 08:27: "התקנה של תוכנת השרת ב main server כגיבוי הייתה צריכה
    /// להתקין גם את המדפסות החסרות!!!"). Run by the SYSTEM task "GOLD FLOW Server updater" (host-update, at start and every 30 minutes),
    /// so it runs after the setup, after every update and whenever the site's list changes. For each wanted printer whose queue is
    /// missing: a Standard TCP/IP port to the printer's address (port 9100) and a machine queue with THE SAME NAME the site prints to,
    /// so a job for "win:M402n_glue" prints here exactly as on GOLD SERVER. It only adds: it never removes or changes an existing queue,
    /// port or driver. The driver is one Windows already has or has in its own store (the hint itself, else the matching class driver,
    /// Microsoft PCL6 or PS); a printer with no fitting driver (an inkjet, an unknown model) is left out and reported, never guessed.
    /// The outcome goes to &lt;data&gt;\print\installed.json (the print module reports it to the site, ניהול → שרתים).
    /// </summary>
    public static class PrinterInstaller
    {
        public const string Pcl6 = "Microsoft PCL6 Class Driver";
        public const string PsClass = "Microsoft PS Class Driver";
        public const int MaxWanted = 60;
        static readonly Regex Ipv4 = new Regex(@"^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$");
        static readonly Regex PsHint = new Regex(@"\b(PS|PS3|PostScript|BR-Script\d?|KPDL)\b", RegexOptions.IgnoreCase);
        static readonly Regex PclHint = new Regex(@"(PCL|\bHP\b|LaserJet|\bOKI\b|Lexmark|\bLBP|Kyocera|Ricoh|Xerox|Samsung|Brother (HL|MFC|DCP)-L)", RegexOptions.IgnoreCase);

        public static string WantedFile(string dataDir) { return Path.Combine(dataDir, "print", "wanted.json"); }
        public static string OutcomeFile(string dataDir) { return Path.Combine(dataDir, "print", "installed.json"); }

        /// <summary>a private address of the plant's own network (10/8, 172.16/12, 192.168/16)</summary>
        public static bool LocalIp(string ip)
        {
            if (ip == null || !Ipv4.IsMatch(ip)) return false;
            var p = ip.Split('.').Select(x => int.Parse(x, CultureInfo.InvariantCulture)).ToArray();
            return p[0] == 10 || (p[0] == 172 && p[1] >= 16 && p[1] <= 31) || (p[0] == 192 && p[1] == 168);
        }

        /// <summary>a queue name Windows takes and that names nothing else: no control characters, no "\" or "," (a share or a port), not too long</summary>
        public static bool QueueOk(string q)
        {
            if (string.IsNullOrWhiteSpace(q) || q.Length > 120 || q.Trim() != q) return false;
            foreach (var c in q) if (char.IsControl(c) || c == '\\' || c == ',' || c == '!') return false;
            return true;
        }

        /// <summary>wanted.json → the printers, each checked here again (the file is written by the service, LocalService, and read as SYSTEM)</summary>
        public static List<WantedPrinter> Parse(string json)
        {
            var o = Json.ParseObject(json);
            object v;
            var list = new List<WantedPrinter>();
            if (!o.TryGetValue("queues", out v) || !(v is List<object>)) return list;
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var x in ((List<object>)v).Take(MaxWanted))
            {
                var d = x as Dictionary<string, object>;
                if (d == null) continue;
                var w = new WantedPrinter { Queue = Json.Str(d, "queue") ?? "", Ip = Json.Str(d, "ip") ?? "", Driver = (Json.Str(d, "driver") ?? "").Trim() };
                if (!QueueOk(w.Queue) || !LocalIp(w.Ip) || !names.Add(w.Queue)) continue;
                if (w.Driver.Length > 120 || w.Driver.Any(char.IsControl)) w.Driver = "";
                list.Add(w);
            }
            return list;
        }

        /// <summary>
        /// The owner's driver first, then a class driver the model speaks. The queue's name counts too: GOLD's Canon is
        /// "LBP211/212" on "Canon UFR II B/W Class Driver", which names no model (17.12), and those LBPs print PCL 6.
        /// </summary>
        public static List<string> DriverChoices(string hint, string queue = "")
        {
            var c = new List<string>();
            if (!string.IsNullOrEmpty(hint)) c.Add(hint);
            var both = ((hint ?? "") + " " + (queue ?? "")).Trim();
            if (!string.IsNullOrEmpty(hint) && PsHint.IsMatch(hint)) c.Add(PsClass);
            else if (both.Length > 0 && PclHint.IsMatch(both)) c.Add(Pcl6);
            return c.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        public static string PortName(string ip) { return "GF_" + ip; }

        public static List<InstallOutcome> Run(IList<WantedPrinter> wanted, IPrinterSystem sys)
        {
            var outcomes = new List<InstallOutcome>();
            var queues = new HashSet<string>(sys.Queues(), StringComparer.OrdinalIgnoreCase);
            var drivers = new HashSet<string>(sys.Drivers(), StringComparer.OrdinalIgnoreCase);
            foreach (var w in wanted)
            {
                var r = new InstallOutcome { Queue = w.Queue };
                outcomes.Add(r);
                if (queues.Contains(w.Queue)) { r.State = "exists"; continue; }
                string driver = null, why = "";
                foreach (var d in DriverChoices(w.Driver, w.Queue))
                {
                    if (drivers.Contains(d)) { driver = d; break; }
                    var e = sys.InstallDriver(d);
                    if (e == null) { drivers.Add(d); driver = d; break; }
                    why = e;
                }
                if (driver == null) { r.State = "no-driver"; r.Why = string.IsNullOrEmpty(w.Driver) ? "no driver known for this printer" : Clip(why); continue; }
                r.Driver = driver;
                var port = PortName(w.Ip);
                var pe = sys.EnsurePort(port, w.Ip);
                if (pe != null) { r.State = "failed"; r.Why = Clip("port: " + pe); continue; }
                var qe = sys.AddQueue(w.Queue, port, driver);
                if (qe != null) { r.State = "failed"; r.Why = Clip("queue: " + qe); continue; }
                queues.Add(w.Queue);
                r.State = "installed";
            }
            return outcomes;
        }

        static string Clip(string s) { return Discovery.PrinterFinding.Clip(s ?? "", 160); }

        public static string ToJson(IList<InstallOutcome> outcomes, DateTimeOffset at)
        {
            return "{\n  \"at\": " + Json.Quote(at.ToUniversalTime().ToString("o", CultureInfo.InvariantCulture)) + ",\n  \"printers\": [" +
                string.Join(",", outcomes.Select(r => "\n    {\"queue\":" + Json.Quote(r.Queue) + ",\"state\":" + Json.Quote(r.State) + ",\"driver\":" + Json.Quote(r.Driver) + ",\"why\":" + Json.Quote(r.Why) + "}")) +
                "\n  ]\n}\n";
        }

        /// <summary>
        /// One run from the data folder: nothing when there is no wanted.json (no print role). Writes installed.json only when something
        /// changed, so the service's discovery runs again at once (HostRuntime watches the file) and the site learns the new queue.
        /// Returns the outcomes, or null when there was nothing to do.
        /// </summary>
        public static List<InstallOutcome> RunFromData(string dataDir, IPrinterSystem sys, Func<DateTimeOffset> now, Action<string, string> log)
        {
            var file = WantedFile(dataDir);
            if (!File.Exists(file)) return null;
            List<WantedPrinter> wanted;
            try { wanted = Parse(ConfigFile.Read(file)); }
            catch (Exception e) { log("PRINTERS_INSTALL", "wanted.json unreadable: " + e.GetType().Name); return null; }
            var outcomes = Run(wanted, sys);
            var installed = outcomes.Count(r => r.State == "installed");
            var missing = outcomes.Count(r => r.State == "no-driver" || r.State == "failed");
            var outFile = OutcomeFile(dataDir);
            var old = File.Exists(outFile) ? StripAt(File.ReadAllText(outFile)) : "";
            var text = ToJson(outcomes, now());
            if (installed > 0 || StripAt(text) != old)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(outFile));
                File.WriteAllText(outFile, text, ConfigFile.Utf8NoBom);
            }
            log("PRINTERS_INSTALL", outcomes.Count + " wanted, " + installed + " installed now, " + missing + " not installed");
            return outcomes;
        }

        static string StripAt(string json) { return Regex.Replace(json ?? "", "\"at\": \"[^\"]*\"", ""); }
    }
}
