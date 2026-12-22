using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace GoldFlow.Server.Discovery
{
    /// <summary>An IPv4 address of this computer with its mask: the subnet to look at.</summary>
    public sealed class OwnAddress
    {
        public uint Address;
        public int Prefix;
    }

    /// <summary>The probes the scan uses. Real ones below; the tests give fakes (no test touches a network).</summary>
    public sealed class NetworkProbes
    {
        /// <summary>is the TCP port open on the host (connect, then close; nothing is sent)</summary>
        public Func<string, int, bool> TcpOpen;
        /// <summary>SNMP v1 sysDescr with community "public", read-only, or null</summary>
        public Func<string, string> SysDescr;
        /// <summary>the title of the printer's own web page, or null</summary>
        public Func<string, string> HttpTitle;

        public static NetworkProbes Real()
        {
            return new NetworkProbes
            {
                TcpOpen = (ip, port) => TcpProbe(ip, port, 400),
                SysDescr = ip => Snmp.GetSysDescr(ip, 161, 800),
                HttpTitle = ip => HttpTitleOf(ip, 80, 1500),
            };
        }

        public static bool TcpProbe(string ip, int port, int timeoutMs)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    var r = c.BeginConnect(ip, port, null, null);
                    if (!r.AsyncWaitHandle.WaitOne(timeoutMs)) return false;
                    c.EndConnect(r);
                    return c.Connected;
                }
            }
            catch (Exception)
            {
                return false;
            }
        }

        static readonly Regex Title = new Regex("<title[^>]*>(.*?)</title>", RegexOptions.IgnoreCase | RegexOptions.Singleline);

        public static string TitleFrom(string html)
        {
            var m = Title.Match(html ?? "");
            if (!m.Success) return null;
            var t = PrinterFinding.Clip(WebUtility.HtmlDecode(m.Groups[1].Value), 160);
            return t.Length == 0 ? null : t;
        }

        /// <summary>GET / on the printer's own page: only the first 8 KB, no redirect, no cookies, the answer's title</summary>
        public static string HttpTitleOf(string ip, int port, int timeoutMs)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://" + ip + (port == 80 ? "" : ":" + port) + "/");
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.AllowAutoRedirect = false;
                req.UserAgent = "GOLD FLOW Server/" + HostRuntime.Version;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var s = resp.GetResponseStream())
                {
                    var buf = new byte[8192];
                    var got = 0;
                    int n;
                    while (got < buf.Length && (n = s.Read(buf, got, buf.Length - got)) > 0) got += n;
                    return TitleFrom(Encoding.UTF8.GetString(buf, 0, got));
                }
            }
            catch (Exception)
            {
                return null;
            }
        }
    }

    /// <summary>
    /// Network discovery (docs/specs/gold-flow-server.md §4): opt-in, slow and mild on purpose, so it never trips a customer's IDS.
    ///   • only the computer's own IPv4 subnets, at most a /24 each (a wider mask is cut to the /24 around the address), never an
    ///     address outside a private range, never the computer itself;
    ///   • at most MaxConnections (20) connections at a time;
    ///   • TCP 9100 and 631; a host with neither open is skipped and gets nothing else; of one that has, the model is read by SNMP v1
    ///     sysDescr (community "public", read-only), else the printer's own web page title.
    /// </summary>
    public static class NetworkPrinters
    {
        public const int MaxConnections = 20;
        public const int MaxSubnets = 4;
        public static readonly int[] Ports = { 9100, 631 };

        public static uint ToUint(string ip)
        {
            var b = IPAddress.Parse(ip).GetAddressBytes();
            return ((uint)b[0] << 24) | ((uint)b[1] << 16) | ((uint)b[2] << 8) | b[3];
        }

        public static string ToIp(uint a)
        {
            return ((a >> 24) & 255) + "." + ((a >> 16) & 255) + "." + ((a >> 8) & 255) + "." + (a & 255);
        }

        /// <summary>private ranges only (10/8, 172.16/12, 192.168/16): the scan never leaves the local network</summary>
        public static bool IsPrivate(uint a)
        {
            var o1 = a >> 24;
            var o2 = (a >> 16) & 255;
            return o1 == 10 || (o1 == 172 && o2 >= 16 && o2 <= 31) || (o1 == 192 && o2 == 168);
        }

        /// <summary>The addresses to try: each own subnet cut to at most a /24, without the network and broadcast address and the computer's own.</summary>
        public static List<string> Targets(IEnumerable<OwnAddress> own)
        {
            var mine = new HashSet<uint>(own.Select(o => o.Address));
            var seen = new HashSet<uint>();
            var result = new List<string>();
            var subnets = 0;
            foreach (var o in own)
            {
                if (!IsPrivate(o.Address)) continue;
                var prefix = Math.Max(24, Math.Min(30, o.Prefix));
                var mask = ~((1u << (32 - prefix)) - 1);
                var net = o.Address & mask;
                if (!seen.Add(net)) continue;
                if (++subnets > MaxSubnets) break;
                var broadcast = net | ~mask;
                for (var a = net + 1; a < broadcast; a++)
                    if (!mine.Contains(a)) result.Add(ToIp(a));
            }
            return result;
        }

        /// <summary>This computer's IPv4 addresses and masks (up, not loopback, not a tunnel).</summary>
        public static List<OwnAddress> OwnAddresses()
        {
            var list = new List<OwnAddress>();
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up || ni.NetworkInterfaceType == NetworkInterfaceType.Loopback || ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    foreach (var u in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (u.Address.AddressFamily != AddressFamily.InterNetwork || u.IPv4Mask == null) continue;
                        var prefix = 0;
                        foreach (var b in u.IPv4Mask.GetAddressBytes()) for (var i = 7; i >= 0; i--) if ((b & (1 << i)) != 0) prefix++;
                        list.Add(new OwnAddress { Address = ToUint(u.Address.ToString()), Prefix = prefix });
                    }
                }
            }
            catch (Exception) { }
            return list;
        }

        /// <summary>Scan the targets with at most MaxConnections at a time. Findings in address order.</summary>
        public static List<PrinterFinding> Scan(IList<string> targets, NetworkProbes probes, Func<bool> cancelled = null)
        {
            var queue = new ConcurrentQueue<string>(targets);
            var found = new ConcurrentBag<PrinterFinding>();
            var workers = new List<Thread>();
            for (var i = 0; i < Math.Min(MaxConnections, Math.Max(1, targets.Count)); i++)
            {
                var t = new Thread(() =>
                {
                    string ip;
                    while ((cancelled == null || !cancelled()) && queue.TryDequeue(out ip))
                    {
                        try
                        {
                            var open = Ports.Where(p => probes.TcpOpen(ip, p)).ToList();
                            if (open.Count == 0) continue;
                            var model = probes.SysDescr(ip) ?? probes.HttpTitle(ip) ?? "";
                            found.Add(new PrinterFinding { Name = model.Length > 0 ? model : ip, Ip = ip, Model = model, OpenPorts = open });
                        }
                        catch (Exception) { }
                    }
                }) { IsBackground = true };
                workers.Add(t);
                t.Start();
            }
            foreach (var t in workers) t.Join();
            return found.OrderBy(f => ToUint(f.Ip)).Take(LocalPrinters.Max).ToList();
        }
    }
}
