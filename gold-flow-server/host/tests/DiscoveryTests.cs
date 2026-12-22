using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using GoldFlow.Server.Discovery;

namespace GoldFlow.Server.Tests
{
    /// <summary>Printer discovery (spec §4, stage 8): portable tests, no WMI and no real network beyond 127.0.0.1.</summary>
    public static class DiscoveryTests
    {
        static LocalFacts Facts()
        {
            var f = new LocalFacts();
            f.Queues.Add(new QueueFact { Name = "Lexmark Office", Driver = "Lexmark Universal v2", Port = "IP_10.20.30.51", Shared = true });
            f.Queues.Add(new QueueFact { Name = "Microsoft Print to PDF", Driver = "Microsoft Print To PDF", Port = "PORTPROMPT:" });
            f.Ports.Add(new PortFact { Name = "IP_10.20.30.51", Host = "10.20.30.51" });
            f.Ports.Add(new PortFact { Name = "IP_printer.local", Host = "printer.local" });
            // the fax queue of GOLD-SERVER: installed in one user's profile only
            f.UserPrinters.Add(new UserPrinterFact { User = "GOLD-SERVER\\pisga", Name = "Lexmark Universal Fax", Port = "IP_10.20.30.51" });
            // a printer that is also a machine queue is not "only by user"
            f.UserPrinters.Add(new UserPrinterFact { User = "GOLD-SERVER\\pisga", Name = "Lexmark Office", Port = "IP_10.20.30.51" });
            f.UserPrinters.Add(new UserPrinterFact { User = "GOLD-SERVER\\dana", Name = "Lexmark Universal Fax", Port = "" });
            f.UserPrinters.Add(new UserPrinterFact { User = "GOLD-SERVER\\dana", Name = "Lexmark Universal Fax", Port = "" });
            return f;
        }

        static string Src(string file)
        {
            var root = Environment.GetEnvironmentVariable("GF_HOST_SRC") ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "..", "src");
            return File.ReadAllText(Path.Combine(root, file));
        }

        public static void All(Runner r)
        {
            r.Run("local printers: the queues the service sees with the address of their port; a per-user printer is \"seen only by user X\"", () =>
            {
                var f = LocalPrinters.Build(Facts());
                Assert.Equal(4, f.Count, "two queues, and the fax once for each of the two users");
                var office = f.First(x => x.Name == "Lexmark Office");
                Assert.Equal("10.20.30.51", office.Ip, "the port's address");
                Assert.True(office.Shared && office.SeenOnlyBy == "", "a machine queue is seen by everyone");
                Assert.Equal("", f.First(x => x.Name == "Microsoft Print to PDF").Ip, "a port with no address");
                var fax = f.Where(x => x.Name == "Lexmark Universal Fax").ToList();
                Assert.Equal("GOLD-SERVER\\dana,GOLD-SERVER\\pisga", string.Join(",", fax.Select(x => x.SeenOnlyBy)), "each user once, in order");
                Assert.Equal("10.20.30.51", fax.First(x => x.SeenOnlyBy.EndsWith("pisga")).Ip, "its port resolves too");
            });

            r.Run("local printers: only an IPv4 address is an address; the registry's connection key becomes \\\\server\\queue; at most 100", () =>
            {
                Assert.Equal("", LocalPrinters.IpOf("printer.local"), "a name is not an address");
                Assert.Equal("", LocalPrinters.IpOf("fe80::1"), "nor is IPv6");
                Assert.Equal("192.168.1.9", LocalPrinters.IpOf(" 192.168.1.9 "), "trimmed");
                Assert.Equal("\\\\srv\\HP4", LocalPrinters.ConnectionName(",,srv,HP4"), "key to name");
                var many = new LocalFacts();
                for (var i = 0; i < 250; i++) many.Queues.Add(new QueueFact { Name = "q" + i });
                Assert.Equal(100, LocalPrinters.Build(many).Count, "bounded");
            });

            r.Run("local printers 17.12: a port that names the printer (HP NPI…, Lexmark ET00…) and a WSD port get the printer's address, so MAIN can build the backup queue", () =>
            {
                var facts = new LocalFacts();
                facts.Queues.Add(new QueueFact { Name = "OKI_TAMIR", Driver = "HP LaserJet Pro M402-M403 PCL 6", Port = "HPLaserJetM402dw_copy_3" });
                facts.Queues.Add(new QueueFact { Name = "ET0021B719BD7E", Driver = "Lexmark MX410 Series XL", Port = "ET0021B719BD7E-2" });
                facts.Queues.Add(new QueueFact { Name = "LBP211/212", Driver = "Canon UFR II B/W Class Driver", Port = "WSD-ac9f3a8e-a966-418f-bfc0-11dac0ab9b13.0067" });
                facts.Queues.Add(new QueueFact { Name = "M402n", Port = "10.20.30.108" });
                facts.Queues.Add(new QueueFact { Name = "Gone", Port = "OLDHOST" });
                facts.Queues.Add(new QueueFact { Name = "PDF", Port = "PORTPROMPT:" });
                facts.Ports.Add(new PortFact { Name = "HPLaserJetM402dw_copy_3", Host = "NPIA70637" });
                facts.Ports.Add(new PortFact { Name = "ET0021B719BD7E-2", Host = "ET0021B719BD7E" });
                facts.Ports.Add(new PortFact { Name = "10.20.30.108", Host = "10.20.30.108" });
                facts.Ports.Add(new PortFact { Name = "OLDHOST", Host = "oldhost" });
                facts.WsdHosts["WSD-ac9f3a8e-a966-418f-bfc0-11dac0ab9b13.0067"] = "10.20.30.40";
                var asked = new List<string>();
                facts.Resolve = h =>
                {
                    asked.Add(h);
                    if (h == "NPIA70637") return "10.20.30.120";
                    if (h == "ET0021B719BD7E") return "10.20.30.130";
                    throw new Exception("no such host");
                };
                var f = LocalPrinters.Build(facts);
                Assert.Equal("10.20.30.120", f.First(x => x.Name == "OKI_TAMIR").Ip, "HP's own host name resolved");
                Assert.Equal("10.20.30.130", f.First(x => x.Name == "ET0021B719BD7E").Ip, "Lexmark's host name resolved");
                Assert.Equal("10.20.30.40", f.First(x => x.Name == "LBP211/212").Ip, "the WSD device's address");
                Assert.Equal("10.20.30.108", f.First(x => x.Name == "M402n").Ip, "an address is not looked up");
                Assert.Equal("", f.First(x => x.Name == "Gone").Ip, "a name that does not resolve stays empty, no crash");
                Assert.Equal("", f.First(x => x.Name == "PDF").Ip, "no port host, nothing looked up");
                Assert.Equal("NPIA70637,ET0021B719BD7E,oldhost", string.Join(",", asked), "only host names, each once");
                Assert.Equal("", LocalPrinters.Build(new LocalFacts { Queues = { new QueueFact { Name = "x", Port = "p" } }, Ports = { new PortFact { Name = "p", Host = "NPIA70637" } } }).First().Ip, "no resolver: as before");
            });

            r.Run("local printers: WSD port id, a device URL's host, what counts as a host name", () =>
            {
                Assert.Equal("ac9f3a8e-a966-418f-bfc0-11dac0ab9b13", LocalPrinters.WsdId("WSD-AC9F3A8E-a966-418f-bfc0-11dac0ab9b13.0067"), "id, lower case");
                Assert.Equal("", LocalPrinters.WsdId("ET0021B719BD7E-2"), "not WSD");
                Assert.Equal("10.20.30.40", LocalPrinters.UrlHost("http://10.20.30.40:80/wsd/mfp"), "address");
                Assert.Equal("canon-lbp", LocalPrinters.UrlHost("http://canon-lbp:5357/abc"), "name");
                Assert.Equal("", LocalPrinters.UrlHost("not a url"), "garbage");
                Assert.True(LocalPrinters.HostName("NPIA70637") && LocalPrinters.HostName("printer.local"), "names");
                Assert.True(!LocalPrinters.HostName("10.20.30.1") && !LocalPrinters.HostName("PORTPROMPT:") && !LocalPrinters.HostName("\\\\srv\\q") && !LocalPrinters.HostName(""), "not names");
            });

            r.Run("a finding's JSON: no control characters, bounded, parses back", () =>
            {
                var f = new PrinterFinding { Name = "HP\u0000 \"Laser\"\n", Ip = "10.20.30.2", OpenPorts = { 9100, 631 }, SeenOnlyBy = new string('u', 500) };
                var o = Json.ParseObject(f.ToJson());
                Assert.Equal("HP  \"Laser\"", Json.Str(o, "name"), "control characters out");
                Assert.Equal(80, Json.Str(o, "seenOnlyBy").Length, "bounded");
                Assert.Equal(2, ((List<object>)o["openPorts"]).Count, "ports");
            });

            r.Run("network targets: the own subnet cut to a /24, no own address, no network or broadcast, private ranges only", () =>
            {
                var t = NetworkPrinters.Targets(new[] { new OwnAddress { Address = NetworkPrinters.ToUint("10.1.2.77"), Prefix = 16 } });
                Assert.Equal(253, t.Count, "a /16 is cut to the /24 around the address: 254 hosts minus itself");
                Assert.True(!t.Contains("10.1.2.77") && !t.Contains("10.1.2.0") && !t.Contains("10.1.2.255") && t.All(x => x.StartsWith("10.1.2.")), "only that /24, not the computer");
                var small = NetworkPrinters.Targets(new[] { new OwnAddress { Address = NetworkPrinters.ToUint("192.168.5.70"), Prefix = 26 } });
                Assert.Equal(61, small.Count, "a /26 stays a /26: 62 hosts minus itself");
                Assert.True(small.All(x => NetworkPrinters.ToUint(x) >= NetworkPrinters.ToUint("192.168.5.65") && NetworkPrinters.ToUint(x) <= NetworkPrinters.ToUint("192.168.5.126")), "inside the /26");
                Assert.Equal(0, NetworkPrinters.Targets(new[] { new OwnAddress { Address = NetworkPrinters.ToUint("8.8.8.8"), Prefix = 24 } }).Count, "never a public range");
                Assert.Equal(0, NetworkPrinters.Targets(new[] { new OwnAddress { Address = NetworkPrinters.ToUint("169.254.3.4"), Prefix = 16 } }).Count, "nor link-local");
                Assert.Equal(0, NetworkPrinters.Targets(new[] { new OwnAddress { Address = NetworkPrinters.ToUint("172.32.0.1"), Prefix = 24 } }).Count, "172.32 is outside 172.16/12");
                var two = NetworkPrinters.Targets(new[] { new OwnAddress { Address = NetworkPrinters.ToUint("10.20.30.5"), Prefix = 24 }, new OwnAddress { Address = NetworkPrinters.ToUint("10.20.30.99"), Prefix = 24 } });
                Assert.Equal(252, two.Count, "the same subnet twice is one scan, and neither own address is tried");
                var five = Enumerable.Range(1, 6).Select(i => new OwnAddress { Address = NetworkPrinters.ToUint("10." + i + ".0.5"), Prefix = 24 }).ToList();
                Assert.Equal(4 * 253, NetworkPrinters.Targets(five).Count, "at most four subnets");
            });

            r.Run("network scan: ports 9100 and 631 only, at most 20 connections at a time, SNMP then the web page, silent hosts get nothing else", () =>
            {
                var targets = Enumerable.Range(1, 120).Select(i => "10.9.9." + i).ToList();
                var inflight = 0;
                var peak = 0;
                var tried = new System.Collections.Concurrent.ConcurrentBag<int>();
                var snmpAsked = new System.Collections.Concurrent.ConcurrentBag<string>();
                var probes = new NetworkProbes
                {
                    TcpOpen = (ip, port) =>
                    {
                        var n = Interlocked.Increment(ref inflight);
                        lock (tried) { if (n > peak) peak = n; }
                        tried.Add(port);
                        Thread.Sleep(2);
                        Interlocked.Decrement(ref inflight);
                        return (ip == "10.9.9.10" && port == 9100) || (ip == "10.9.9.20" && port == 631) || (ip == "10.9.9.30" && port == 9100);
                    },
                    SysDescr = ip => { snmpAsked.Add(ip); return ip == "10.9.9.10" ? "Lexmark MS821 version 1.2" : null; },
                    HttpTitle = ip => ip == "10.9.9.20" ? "Brother HL-L2350DW" : null,
                };
                var found = NetworkPrinters.Scan(targets, probes);
                Assert.True(peak <= NetworkPrinters.MaxConnections, "peak " + peak + " connections");
                Assert.True(peak > 1, "it does run in parallel");
                Assert.Equal("10.9.9.10,10.9.9.20,10.9.9.30", string.Join(",", found.Select(f => f.Ip)), "found, in address order");
                Assert.Equal("Lexmark MS821 version 1.2", found[0].Model, "SNMP first");
                Assert.Equal("Brother HL-L2350DW", found[1].Model, "else the web page's title");
                Assert.Equal("10.9.9.30", found[2].Name, "no model: the address is the name");
                Assert.True(tried.All(p => p == 9100 || p == 631), "no other port is touched");
                Assert.Equal("10.9.9.10,10.9.9.20,10.9.9.30", string.Join(",", snmpAsked.OrderBy(x => x)), "SNMP only to hosts with a printer port open");
                Assert.Equal("9100", string.Join(",", found[0].OpenPorts), "the open ports");
            });

            r.Run("SNMP v1: the request is a read-only GET of sysDescr.0 with community public; the answer is read by hand", () =>
            {
                var req = Snmp.BuildGet("public", 0x01020304);
                var hex = BitConverter.ToString(req).Replace("-", "");
                Assert.Equal("302902010004067075626C6963A01C02040102030402010002010030" + "0E300C06082B060102010101000500", hex, "GET, v1, public, sysDescr.0, null value");
                var answer = Respond("Brother HL-L2350DW series", 0);
                Assert.Equal("Brother HL-L2350DW series", Snmp.ParseSysDescr(answer, answer.Length), "the string");
                var err = Respond("x", 2);
                Assert.Null(Snmp.ParseSysDescr(err, err.Length), "an error status is no answer");
                Assert.Null(Snmp.ParseSysDescr(new byte[] { 1, 2, 3 }, 3), "garbage");
                Assert.Null(Snmp.ParseSysDescr(answer, answer.Length - 5), "a cut answer");
                Assert.Null(Snmp.ParseSysDescr(new byte[0], 0), "nothing");
            });

            r.Run("SNMP over UDP and the probes against 127.0.0.1: a fake printer answers, a closed port does not", () =>
            {
                var udp = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
                var port = ((IPEndPoint)udp.Client.LocalEndPoint).Port;
                var t = new Thread(() =>
                {
                    var from = new IPEndPoint(IPAddress.Any, 0);
                    var q = udp.Receive(ref from);
                    var bytes = Respond("Lexmark CX310dn", 0);
                    udp.Send(bytes, bytes.Length, from);
                }) { IsBackground = true };
                t.Start();
                Assert.Equal("Lexmark CX310dn", Snmp.GetSysDescr("127.0.0.1", port, 2000), "asked and answered");
                udp.Close();
                var tcp = new TcpListener(IPAddress.Loopback, 0);
                tcp.Start();
                var open = ((IPEndPoint)tcp.LocalEndpoint).Port;
                Assert.True(NetworkProbes.TcpProbe("127.0.0.1", open, 1000), "an open port");
                tcp.Stop();
                Assert.True(!NetworkProbes.TcpProbe("127.0.0.1", open, 300), "a closed port");
            });

            r.Run("the printer's web page title is read from the first 8 KB, decoded, one line", () =>
            {
                Assert.Equal("HP LaserJet & Co", NetworkProbes.TitleFrom("<html><HEAD><title>\n HP LaserJet &amp; Co </title></head>"), "decoded and trimmed");
                Assert.Null(NetworkProbes.TitleFrom("<html>no title</html>"), "none");
                var web = new TcpListener(IPAddress.Loopback, 0);
                web.Start();
                var port = ((IPEndPoint)web.LocalEndpoint).Port;
                var t = new Thread(() =>
                {
                    using (var c = web.AcceptTcpClient())
                    {
                        var s = c.GetStream();
                        var buf = new byte[2048];
                        s.Read(buf, 0, buf.Length);
                        var body = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<html><title>Ricoh MP 301</title></html>");
                        s.Write(body, 0, body.Length);
                    }
                }) { IsBackground = true };
                t.Start();
                Assert.Equal("Ricoh MP 301", NetworkProbes.HttpTitleOf("127.0.0.1", port, 3000), "over HTTP");
                web.Stop();
            });

            r.Run("config: discovery needs a printing role (the printers module); the network search is a separate opt-in under it", () =>
            {
                Assert.True(!DiscoveryConfig.From(null).PrintingRole, "no config");
                Assert.True(!DiscoveryConfig.From(Json.ParseObject("{\"modules\":[\"backup\",\"monitor\"],\"settings\":{\"printers\":{\"network\":true}}}")).Network, "the network tick needs the role even if the setting is there");
                var c = DiscoveryConfig.From(Json.ParseObject("{\"modules\":[\"print\",\"printers\",\"cache\"],\"settings\":{\"printers\":{\"network\":false}}}"));
                Assert.True(c.PrintingRole && !c.Network, "role without the opt-in");
                Assert.True(DiscoveryConfig.From(Json.ParseObject("{\"modules\":[\"supplier-print\",\"printers\"],\"settings\":{\"printers\":{\"network\":true}}}")).Network, "opted in");
            });

            r.Run("without a printing role nothing runs: no WMI, no profile, no connection, no post, not even on the button", () =>
            {
                var touched = 0;
                var posts = 0;
                var d = new DiscoveryRunner(() => DateTimeOffset.UtcNow, () => new DiscoveryConfig { PrintingRole = false, Network = true }, () => { touched++; return new LocalFacts(); }, () => { touched++; return new List<string> { "10.20.30.1" }; },
                    new NetworkProbes { TcpOpen = (i, p) => { touched++; return false; }, SysDescr = i => { touched++; return null; }, HttpTitle = i => { touched++; return null; } },
                    b => { posts++; return 200; }, (c, m) => { });
                Assert.True(!d.TickLocal() && !d.TickNetwork() && !d.TickLocal(true) && !d.TickNetwork(true), "no tick runs");
                Assert.Null(d.RunNow(), "the button says there is nothing to do");
                Assert.Equal(0, touched + posts, "nothing was read, probed or sent");
                Assert.Equal("off", d.State, "said as off");
            });

            r.Run("the schedule: local once at start then hourly; the network tick only with the opt-in, its own hourly clock; one POST each", () =>
            {
                var clock = new DateTimeOffset(2026, 12, 7, 8, 0, 0, TimeSpan.Zero);
                var cfg = new DiscoveryConfig { PrintingRole = true, Network = false };
                var bodies = new List<string>();
                var logs = new List<string>();
                var scans = 0;
                var d = new DiscoveryRunner(() => clock, () => cfg, Facts, () => { scans++; return new List<string> { "10.20.30.51" }; },
                    new NetworkProbes { TcpOpen = (ip, p) => p == 9100, SysDescr = ip => "Lexmark MS821", HttpTitle = ip => null },
                    b => { bodies.Add(b); return 200; }, (c, m) => logs.Add(c + " " + m));
                Assert.True(d.TickLocal(), "at start");
                Assert.True(!d.TickLocal(), "not again at once");
                Assert.True(!d.TickNetwork(), "no opt-in: no scan");
                Assert.Equal(0, scans, "the targets were not even listed");
                clock = clock.AddMinutes(59);
                Assert.True(!d.TickLocal(), "not before the hour");
                clock = clock.AddMinutes(2);
                Assert.True(d.TickLocal(), "hourly");
                cfg.Network = true;
                Assert.True(d.TickNetwork(), "opted in: it scans at once");
                Assert.True(!d.TickNetwork(), "then hourly");
                clock = clock.AddMinutes(61);
                Assert.True(d.TickNetwork() && d.TickLocal(), "both hourly clocks are separate and both are due");
                Assert.Equal(5, bodies.Count, "one POST per run");
                var local = Json.ParseObject(bodies[0]);
                Assert.Equal("printers", Json.Str(local, "kind"), "kind");
                Assert.Equal("local", Json.Str(local, "part"), "part");
                Assert.Equal(4, ((List<object>)local["printers"]).Count, "the local list");
                var net = Json.ParseObject(bodies[2]);
                Assert.Equal("network", Json.Str(net, "part"), "network part");
                Assert.Equal("Lexmark MS821", Json.Str((Dictionary<string, object>)((List<object>)net["printers"])[0], "model"), "the model");
                Assert.True(net["networkOn"] is bool && (bool)net["networkOn"], "the network search says it is on");
                Assert.Equal("running", d.State, "state");
                var all = string.Join("\n", logs);
                Assert.True(!all.Contains("Lexmark") && !all.Contains("10.0.0") && !all.Contains("pisga"), "the log has counts only: no name, address or user");
            });

            r.Run("the site's answers: 403 (no printing role there) stops discovery for good; another failure is tried again in 5 minutes", () =>
            {
                var clock = new DateTimeOffset(2026, 12, 7, 8, 0, 0, TimeSpan.Zero);
                var status = 500;
                var posts = 0;
                var d = new DiscoveryRunner(() => clock, () => new DiscoveryConfig { PrintingRole = true }, Facts, () => new List<string>(), new NetworkProbes(), b => { posts++; return status; }, (c, m) => { });
                Assert.True(!d.TickLocal(), "a failure");
                Assert.Equal("error", d.State, "said");
                clock = clock.AddMinutes(4);
                Assert.True(!d.TickLocal(), "not yet");
                clock = clock.AddMinutes(2);
                status = 200;
                Assert.True(d.TickLocal(), "tried again after 5 minutes");
                clock = clock.AddHours(2);
                status = 403;
                Assert.True(!d.TickLocal(), "refused");
                Assert.Equal("refused", d.State, "said");
                var before = posts;
                clock = clock.AddHours(5);
                Assert.True(!d.TickLocal() && !d.TickLocal(true) && d.RunNow() == null, "nothing more");
                Assert.Equal(before, posts, "no further request");
            });

            r.Run("a source that throws is a failure to retry, never a crash of the host", () =>
            {
                var d = new DiscoveryRunner(() => DateTimeOffset.UtcNow, () => new DiscoveryConfig { PrintingRole = true, Network = true }, () => { throw new InvalidOperationException("WMI"); },
                    () => { throw new InvalidOperationException("no adapter"); }, new NetworkProbes(), b => 200, (c, m) => { });
                Assert.True(!d.TickLocal(), "local");
                Assert.True(!d.TickNetwork(), "network");
                Assert.Equal("error", d.State, "state");
            });

            r.Run("the button runs the local list now and starts the network scan in the background only when opted in", () =>
            {
                var cfg = new DiscoveryConfig { PrintingRole = true };
                var parts = new List<string>();
                var d = new DiscoveryRunner(() => DateTimeOffset.UtcNow, () => cfg, Facts, () => new List<string> { "10.20.30.51" },
                    new NetworkProbes { TcpOpen = (ip, p) => p == 631, SysDescr = ip => null, HttpTitle = ip => "Brother" }, b => { lock (parts) parts.Add(Json.Str(Json.ParseObject(b), "part")); return 200; }, (c, m) => { });
                Assert.True(d.TickLocal(), "the hourly one ran already");
                var answer = d.RunNow();
                Assert.Equal("local", parts.Last(), "the local list went again, at once");
                Assert.Contains("\"network\":\"off\"", answer, "no opt-in");
                cfg.Network = true;
                answer = d.RunNow();
                Assert.Contains("\"network\":\"started\"", answer, "opt-in");
                for (var i = 0; i < 100 && !parts.Contains("network"); i++) Thread.Sleep(20);
                Assert.True(parts.Contains("network"), "the scan finished and went to the site");
            });

            r.Run("discovery is read-only and has no PowerShell: no process is started, nothing is written, nothing is sent to a printer", () =>
            {
                foreach (var f in new[] { "Discovery/PrinterFinding.cs", "Discovery/LocalPrinters.cs", "Discovery/WindowsPrinterSource.cs", "Discovery/NetworkPrinters.cs", "Discovery/Snmp.cs", "Discovery/DiscoveryRunner.cs" })
                {
                    var code = Src(f);
                    foreach (var bad in new[] { "powershell", "icacls", "Process.Start", "ProcessStartInfo", "cmd.exe", "File.Write", "File.Append", "Registry.SetValue", "SetValue(", "DeleteValue", "CreateSubKey", "InvokeMethod", "PrintDocument", "OpenPrinter" })
                        Assert.True(code.IndexOf(bad, StringComparison.OrdinalIgnoreCase) < 0, f + " must not contain " + bad);
                }
            });

            r.Run("the host's hello says printers is running only under a printing role; the rediscover verb is answered, not \"not in this version\"", () =>
            {
                var rt = Src("HostRuntime.cs");
                Assert.Contains("case \"rediscover\":", rt, "the verb runs");
                Assert.Contains("ReadDiscoveryConfig().PrintingRole", rt, "the state only under the role");
                Assert.Contains("discovery.Stop()", rt, "a revoked computer stops discovery");
            });
        }

        /// <summary>a SNMP v1 GetResponse for sysDescr.0 with the text and an error status, as a printer would send it</summary>
        static byte[] Respond(string text, int errorStatus)
        {
            Func<byte, byte[], byte[]> tlv = (tag, v) =>
            {
                var head = v.Length < 128 ? new[] { tag, (byte)v.Length } : new[] { tag, (byte)0x81, (byte)v.Length };
                return head.Concat(v).ToArray();
            };
            Func<byte[][], byte[]> cat = parts => parts.SelectMany(x => x).ToArray();
            var oid = tlv(0x06, new byte[] { 0x2B, 0x06, 0x01, 0x02, 0x01, 0x01, 0x01, 0x00 });
            var val = tlv(0x04, Encoding.ASCII.GetBytes(text));
            var vb = tlv(0x30, tlv(0x30, cat(new[] { oid, val })));
            var pdu = tlv(0xA2, cat(new[] { tlv(0x02, new byte[] { 1, 2, 3, 4 }), tlv(0x02, new[] { (byte)errorStatus }), tlv(0x02, new byte[] { 0 }), vb }));
            return tlv(0x30, cat(new[] { tlv(0x02, new byte[] { 0 }), tlv(0x04, Encoding.ASCII.GetBytes("public")), pdu }));
        }
    }
}
