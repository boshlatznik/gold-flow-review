using System;
using System.Collections.Generic;
using System.Linq;

namespace GoldFlow.Server.Discovery
{
    /// <summary>A queue of Win32_Printer as the service sees it.</summary>
    public sealed class QueueFact
    {
        public string Name = "";
        public string Driver = "";
        public string Port = "";
        public bool Shared;
    }

    /// <summary>A Win32_TCPIPPrinterPort: the port's name and the address behind it.</summary>
    public sealed class PortFact
    {
        public string Name = "";
        public string Host = "";
    }

    /// <summary>A printer found in one user's profile (HKEY_USERS\SID), with the account's name.</summary>
    public sealed class UserPrinterFact
    {
        public string User = "";
        public string Name = "";
        public string Port = "";
    }

    /// <summary>What the computer says about its printers. Read by WindowsPrinterSource; fakes in the tests.</summary>
    public sealed class LocalFacts
    {
        public List<QueueFact> Queues = new List<QueueFact>();
        public List<PortFact> Ports = new List<PortFact>();
        public List<UserPrinterFact> UserPrinters = new List<UserPrinterFact>();
        /// <summary>a WSD port's device address (the host of its LocationInformation URL), by port name; WSD ports are not TCP/IP ports</summary>
        public Dictionary<string, string> WsdHosts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        /// <summary>a printer's host name (HP's NPIxxxxxx, Lexmark's ET00...) to its IPv4 address; null = no lookup (tests)</summary>
        public Func<string, string> Resolve;
    }

    /// <summary>
    /// Local printers (docs/specs/gold-flow-server.md §4): the queues the service sees (Win32_Printer with the address of its TCP/IP
    /// port), then each printer that is installed in a user's profile and is not one of those queues, listed as "seen only by user X".
    /// That is the fax queue "Lexmark Universal Fax" of GOLD-SERVER (gold-server-host.md stage 3) and an office printer a supplier added
    /// in one profile. Only names and facts; nothing is changed, nothing is printed.
    /// </summary>
    public static class LocalPrinters
    {
        public const int Max = 100;

        public static List<PrinterFinding> Build(LocalFacts facts)
        {
            var ports = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var p in facts.Ports) if (!string.IsNullOrEmpty(p.Name) && !ports.ContainsKey(p.Name)) ports[p.Name] = p.Host ?? "";
            foreach (var w in facts.WsdHosts) if (!string.IsNullOrEmpty(w.Key) && !ports.ContainsKey(w.Key)) ports[w.Key] = w.Value ?? "";
            var looked = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            Func<string, string> ipOf = host => AddressOf(host, facts.Resolve, looked);
            var found = new List<PrinterFinding>();
            var queues = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var q in facts.Queues)
            {
                if (string.IsNullOrWhiteSpace(q.Name) || !queues.Add(q.Name)) continue;
                string ip;
                ports.TryGetValue(q.Port ?? "", out ip);
                found.Add(new PrinterFinding { Name = q.Name, Driver = q.Driver, Port = q.Port, Ip = ipOf(ip), Shared = q.Shared });
            }
            var perUser = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var u in facts.UserPrinters.OrderBy(x => x.User, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.Name, StringComparer.OrdinalIgnoreCase))
            {
                if (string.IsNullOrWhiteSpace(u.Name) || queues.Contains(u.Name)) continue;
                if (!perUser.Add(u.User + "|" + u.Name)) continue;
                string ip;
                ports.TryGetValue(u.Port ?? "", out ip);
                found.Add(new PrinterFinding { Name = u.Name, Port = u.Port, Ip = ipOf(ip), SeenOnlyBy = u.User });
            }
            return found.Take(Max).ToList();
        }

        /// <summary>a port's host is an address only when it is a dotted IPv4 (a name or an IPv6 address is not reported as an IP)</summary>
        public static string IpOf(string host)
        {
            System.Net.IPAddress a;
            if (!string.IsNullOrEmpty(host) && System.Net.IPAddress.TryParse(host.Trim(), out a) && a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork) return a.ToString();
            return "";
        }

        /// <summary>
        /// The IPv4 address behind a port's host. A port made by a printer's own setup often names the printer (HP "NPIA70637", Lexmark
        /// "ET0021B719BD7E") instead of its address; MAIN SERVER cannot build a backup queue without the address (17.12: OKI_TAMIR,
        /// the office Lexmark and the Canon on WSD were never installed there). Each name is looked up once per scan.
        /// </summary>
        public static string AddressOf(string host, Func<string, string> resolve, Dictionary<string, string> looked)
        {
            var ip = IpOf(host);
            if (ip.Length > 0 || resolve == null || !HostName(host)) return ip;
            var h = host.Trim();
            string got;
            if (!looked.TryGetValue(h, out got))
            {
                try { got = IpOf(resolve(h)); }
                catch (Exception) { got = ""; }
                looked[h] = got;
            }
            return got;
        }

        static readonly System.Text.RegularExpressions.Regex HostRx = new System.Text.RegularExpressions.Regex(@"^[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\.[A-Za-z0-9-]{1,63})*$");

        /// <summary>a DNS host name (letters, digits, dashes, dots), not an address, a path or a port monitor's name</summary>
        public static bool HostName(string host)
        {
            if (string.IsNullOrWhiteSpace(host)) return false;
            var h = host.Trim();
            return h.Length <= 253 && HostRx.IsMatch(h) && IpOf(h).Length == 0 && !h.Contains("..");
        }

        static readonly System.Text.RegularExpressions.Regex WsdRx = new System.Text.RegularExpressions.Regex(@"^WSD-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

        /// <summary>the device id inside a WSD port's name ("WSD-ac9f3a8e-….0067" gives "ac9f3a8e-…"), or "" for any other port</summary>
        public static string WsdId(string port)
        {
            var m = WsdRx.Match(port ?? "");
            return m.Success ? m.Groups[1].Value.ToLowerInvariant() : "";
        }

        /// <summary>the host of a WSD device's LocationInformation ("http://10.20.30.40:80/wsd/mfp" gives "10.20.30.40"), or ""</summary>
        public static string UrlHost(string url)
        {
            Uri u;
            if (string.IsNullOrWhiteSpace(url) || !Uri.TryCreate(url.Trim(), UriKind.Absolute, out u)) return "";
            return u.HostNameType == UriHostNameType.IPv4 || u.HostNameType == UriHostNameType.Dns ? u.Host : "";
        }

        /// <summary>"\\server\queue" from the registry key ",,server,queue" (the registry cannot hold a backslash in a key name)</summary>
        public static string ConnectionName(string key)
        {
            if (string.IsNullOrEmpty(key)) return "";
            var parts = key.Split(',').Where(p => p.Length > 0).ToArray();
            return parts.Length >= 2 ? "\\\\" + string.Join("\\", parts) : key.Replace(",", "\\");
        }
    }
}
