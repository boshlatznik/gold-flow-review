using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Management;
using System.Security.Principal;
using Microsoft.Win32;

namespace GoldFlow.Server.Discovery
{
    /// <summary>
    /// Reads the facts from Windows: WMI (Win32_Printer, Win32_TCPIPPrinterPort) and the loaded user profiles (HKEY_USERS). No script host,
    /// no process is started: a service that launches a script host looks like malware to EDR products (spec §4). Read-only.
    /// </summary>
    public static class WindowsPrinterSource
    {
        public static LocalFacts Read()
        {
            var f = new LocalFacts();
            try
            {
                using (var s = new ManagementObjectSearcher("SELECT Name, DriverName, PortName, Shared FROM Win32_Printer"))
                using (var all = s.Get())
                    foreach (ManagementBaseObject o in all)
                    {
                        f.Queues.Add(new QueueFact { Name = Str(o, "Name"), Driver = Str(o, "DriverName"), Port = Str(o, "PortName"), Shared = o["Shared"] is bool && (bool)o["Shared"] });
                        o.Dispose();
                    }
            }
            catch (ManagementException) { }
            try
            {
                using (var s = new ManagementObjectSearcher("SELECT Name, HostAddress FROM Win32_TCPIPPrinterPort"))
                using (var all = s.Get())
                    foreach (ManagementBaseObject o in all)
                    {
                        f.Ports.Add(new PortFact { Name = Str(o, "Name"), Host = Str(o, "HostAddress") });
                        o.Dispose();
                    }
            }
            catch (ManagementException) { }
            ReadUsers(f);
            ReadWsd(f);
            f.Resolve = Lookup;
            return f;
        }

        const string WsdDevices = "SYSTEM\\CurrentControlSet\\Enum\\SWD\\DAFWSDProvider";

        /// <summary>
        /// A WSD port is no TCP/IP port, so WMI gives no address for it (LBP211/212 on GOLD-SERVER, 17.12). Its device's node under
        /// Enum\SWD\DAFWSDProvider carries the id that is in the port's name and LocationInformation = the device's URL. Read-only.
        /// </summary>
        static void ReadWsd(LocalFacts f)
        {
            var ids = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var q in f.Queues)
            {
                var id = LocalPrinters.WsdId(q.Port);
                if (id.Length > 0 && !ids.ContainsKey(q.Port)) ids[q.Port] = id;
            }
            if (ids.Count == 0) return;
            try
            {
                using (var root = Registry.LocalMachine.OpenSubKey(WsdDevices))
                {
                    if (root == null) return;
                    foreach (var name in root.GetSubKeyNames())
                        foreach (var port in ids.Where(x => name.IndexOf(x.Value, StringComparison.OrdinalIgnoreCase) >= 0).Select(x => x.Key).ToList())
                        {
                            if (f.WsdHosts.ContainsKey(port)) continue;
                            using (var dev = root.OpenSubKey(name))
                            {
                                var host = LocalPrinters.UrlHost(dev == null ? "" : dev.GetValue("LocationInformation") as string);
                                if (host.Length > 0) f.WsdHosts[port] = host;
                            }
                        }
                }
            }
            catch (Exception) { }
        }

        /// <summary>a host name to its IPv4 address, waiting at most 3 seconds; "" when it does not resolve</summary>
        static string Lookup(string host)
        {
            try
            {
                var t = Dns.GetHostAddressesAsync(host);
                if (!t.Wait(3000)) return "";
                var a = t.Result.FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork);
                return a == null ? "" : a.ToString();
            }
            catch (Exception) { return ""; }
        }

        static string Str(ManagementBaseObject o, string name)
        {
            var v = o[name];
            return v == null ? "" : v.ToString();
        }

        /// <summary>
        /// A printer installed per user lives in that user's profile, which the service does not see through WMI. Every loaded profile
        /// (a real user's SID, S-1-5-21-…) is read: the printers it has (Devices) and its connections to shared queues.
        /// </summary>
        static void ReadUsers(LocalFacts f)
        {
            string[] sids;
            try { sids = Registry.Users.GetSubKeyNames(); }
            catch (Exception) { return; }
            foreach (var sid in sids)
            {
                if (!sid.StartsWith("S-1-5-21-", StringComparison.Ordinal) || sid.EndsWith("_Classes", StringComparison.Ordinal)) continue;
                var user = AccountOf(sid);
                try
                {
                    using (var devices = Registry.Users.OpenSubKey(sid + "\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Devices"))
                        if (devices != null)
                            foreach (var name in devices.GetValueNames())
                            {
                                var v = devices.GetValue(name) as string ?? "";
                                var comma = v.IndexOf(',');
                                f.UserPrinters.Add(new UserPrinterFact { User = user, Name = name, Port = comma >= 0 ? v.Substring(comma + 1).Trim() : "" });
                            }
                    using (var conns = Registry.Users.OpenSubKey(sid + "\\Printers\\Connections"))
                        if (conns != null)
                            foreach (var key in conns.GetSubKeyNames())
                                f.UserPrinters.Add(new UserPrinterFact { User = user, Name = LocalPrinters.ConnectionName(key), Port = "" });
                }
                catch (Exception) { }
            }
        }

        static string AccountOf(string sid)
        {
            try { return new SecurityIdentifier(sid).Translate(typeof(NTAccount)).Value; }
            catch (Exception) { return sid; }
        }
    }
}
