using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using GoldFlow.Server.Printing;

namespace GoldFlow.Server.Tests
{
    /// <summary>
    /// The printer installer (the owner 16.12.2026: MAIN SERVER, the backup, had none of the plant's printers, so it could not print when GOLD
    /// SERVER's agent was down). Portable tests with a stand-in Windows: nothing is installed anywhere.
    /// </summary>
    public static class PrinterInstallTests
    {
        sealed class FakeWindows : IPrinterSystem
        {
            public readonly List<string> QueueList = new List<string>();
            public readonly List<string> DriverList = new List<string>();
            public readonly HashSet<string> Store = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { PrinterInstaller.Pcl6, PrinterInstaller.PsClass };
            public readonly List<string> Ports = new List<string>();
            public readonly List<string> Added = new List<string>();
            public string PortError;
            public ICollection<string> Queues() { return QueueList; }
            public ICollection<string> Drivers() { return DriverList; }
            public string InstallDriver(string name)
            {
                if (!Store.Contains(name)) return "not in store";
                DriverList.Add(name);
                return null;
            }
            public string EnsurePort(string name, string ip)
            {
                if (PortError != null) return PortError;
                if (!Ports.Contains(name)) Ports.Add(name + "=" + ip);
                return null;
            }
            public string AddQueue(string queue, string port, string driver)
            {
                Added.Add(queue + "|" + port + "|" + driver);
                QueueList.Add(queue);
                return null;
            }
        }

        static WantedPrinter W(string q, string ip, string d) { return new WantedPrinter { Queue = q, Ip = ip, Driver = d }; }

        public static void All(Runner r)
        {
            r.Run("printer install 17.12: the Canon \"LBP211/212\" on the UFR II class driver falls back to PCL 6 by its queue name", () =>
            {
                var win = new FakeWindows();
                var outs = PrinterInstaller.Run(new[] { W("LBP211/212", "10.20.30.40", "Canon UFR II B/W Class Driver") }, win);
                Assert.Equal("installed", outs[0].State, "installed");
                Assert.Equal(PrinterInstaller.Pcl6, outs[0].Driver, "PCL6 class driver");
                Assert.Equal("Canon UFR II B/W Class Driver," + PrinterInstaller.Pcl6, string.Join(",", PrinterInstaller.DriverChoices("Canon UFR II B/W Class Driver", "LBP211/212")), "its own first");
                Assert.Equal("Epson ET-2850 Series", string.Join(",", PrinterInstaller.DriverChoices("Epson ET-2850 Series", "Office")), "an inkjet still gets no guess");
            });

            r.Run("printer install: a missing queue gets the SAME name, a TCP/IP port to its address and the class driver; an existing one is left alone", () =>
            {
                var win = new FakeWindows();
                win.QueueList.Add("OKI_TAMIR");
                var outs = PrinterInstaller.Run(new[]
                {
                    W("M402n_glue", "10.20.30.40", "HP LaserJet Pro M402-M403n PCL 6"),
                    W("oki_tamir", "10.20.30.43", "OKI B412(PCL6)"),
                    W("Lexmark PS", "10.20.30.44", "Lexmark Universal v2 PS3"),
                }, win);
                Assert.Equal("installed", outs[0].State, "glue installed");
                Assert.Equal(PrinterInstaller.Pcl6, outs[0].Driver, "the PCL6 class driver (the HP driver is not in the store)");
                Assert.Equal("exists", outs[1].State, "an existing queue (any case) is not touched");
                Assert.Equal(PrinterInstaller.PsClass, outs[2].Driver, "a PostScript printer gets the PS class driver");
                Assert.Equal("M402n_glue|GF_10.20.30.40|" + PrinterInstaller.Pcl6, win.Added[0], "same name, port to its address");
                Assert.Equal(2, win.Added.Count, "only the missing ones");
            });

            r.Run("printer install: the printer's own driver when Windows has it; no fitting driver (an inkjet, nothing known) is left out, never guessed", () =>
            {
                var win = new FakeWindows();
                win.DriverList.Add("HP LaserJet Pro M402-M403n PCL 6");
                var outs = PrinterInstaller.Run(new[]
                {
                    W("M402n", "10.20.30.41", "HP LaserJet Pro M402-M403n PCL 6"),
                    W("ET0021B719BD7E", "10.20.30.45", "EPSON ET-2810 Series"),
                    W("Unknown", "10.20.30.46", ""),
                }, win);
                Assert.Equal("HP LaserJet Pro M402-M403n PCL 6", outs[0].Driver, "its own driver");
                Assert.Equal("no-driver", outs[1].State, "an Epson inkjet: no class driver fits");
                Assert.Equal("no-driver", outs[2].State, "no driver known");
                Assert.Equal(1, win.Added.Count, "only the one with a driver");
            });

            r.Run("printer install: a port that cannot be made is a failure with the reason, and nothing is added", () =>
            {
                var win = new FakeWindows { PortError = "access denied" };
                var outs = PrinterInstaller.Run(new[] { W("M402n_glue", "10.20.30.40", "HP LaserJet PCL 6") }, win);
                Assert.Equal("failed", outs[0].State, "failed");
                Assert.Contains("access denied", outs[0].Why, "why");
                Assert.Equal(0, win.Added.Count, "no queue");
            });

            r.Run("wanted.json read as SYSTEM: only plain queue names on private addresses, once each", () =>
            {
                var list = PrinterInstaller.Parse("{\"queues\":[{\"queue\":\"M402n_glue\",\"ip\":\"10.20.30.40\",\"driver\":\"HP\"},{\"queue\":\"m402n_glue\",\"ip\":\"10.20.30.41\"}," +
                    "{\"queue\":\"\\\\\\\\pc\\\\share\",\"ip\":\"10.20.30.42\"},{\"queue\":\"Pub\",\"ip\":\"8.8.8.8\"},{\"queue\":\"A,B\",\"ip\":\"10.20.30.47\"},{\"queue\":\"Loop\",\"ip\":\"127.0.0.1\"}]}");
                Assert.Equal(1, list.Count, "one left");
                Assert.Equal("M402n_glue", list[0].Queue, "the plain one");
            });

            r.Run("from the data folder: nothing without wanted.json; installed.json written with each printer's outcome", () =>
            {
                var dir = Path.Combine(Path.GetTempPath(), "gf-pi-" + Guid.NewGuid().ToString("N"));
                try
                {
                    var win = new FakeWindows();
                    var logs = new List<string>();
                    Assert.Null(PrinterInstaller.RunFromData(dir, win, () => DateTimeOffset.Now, (c, m) => logs.Add(m)), "no print role: nothing");
                    Directory.CreateDirectory(Path.Combine(dir, "print"));
                    File.WriteAllText(PrinterInstaller.WantedFile(dir), "{\"queues\":[{\"queue\":\"M402n_glue\",\"ip\":\"10.20.30.40\",\"driver\":\"HP LaserJet PCL 6\"}]}");
                    var outs = PrinterInstaller.RunFromData(dir, win, () => DateTimeOffset.Now, (c, m) => logs.Add(m));
                    Assert.Equal("installed", outs.Single().State, "installed");
                    var saved = Json.ParseObject(File.ReadAllText(PrinterInstaller.OutcomeFile(dir)));
                    Assert.Contains("\"state\":\"installed\"", File.ReadAllText(PrinterInstaller.OutcomeFile(dir)), "outcome saved");
                    Assert.NotNull(saved["at"], "with its time");
                    var second = PrinterInstaller.RunFromData(dir, win, () => DateTimeOffset.Now, (c, m) => logs.Add(m));
                    Assert.Equal("exists", second.Single().State, "the next run finds it");
                }
                finally
                {
                    if (Directory.Exists(dir)) Directory.Delete(dir, true);
                }
            });
        }
    }
}
