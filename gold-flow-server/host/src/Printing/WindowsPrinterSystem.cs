using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Management;
using System.Runtime.InteropServices;

namespace GoldFlow.Server.Printing
{
    /// <summary>
    /// Windows' printers for PrinterInstaller, as SYSTEM: WMI for what is there and for the TCP/IP port, the spooler's own API for the
    /// driver (only from Windows' driver store: InstallPrinterDriverFromPackage, nothing downloaded) and the queue (AddPrinter). No script
    /// host and no process is started.
    /// </summary>
    public sealed class WindowsPrinterSystem : IPrinterSystem
    {
        static ManagementScope Scope()
        {
            var s = new ManagementScope(@"\\.\root\cimv2", new ConnectionOptions { EnablePrivileges = true });
            s.Connect();
            return s;
        }

        static ICollection<string> Names(string wql, string field)
        {
            var list = new List<string>();
            using (var s = new ManagementObjectSearcher(Scope(), new ObjectQuery(wql)))
            using (var all = s.Get())
                foreach (ManagementBaseObject o in all)
                {
                    var v = o[field];
                    if (v != null) list.Add(v.ToString());
                    o.Dispose();
                }
            return list;
        }

        public ICollection<string> Queues() { return Names("SELECT Name FROM Win32_Printer WHERE Local = TRUE", "Name"); }

        public ICollection<string> Drivers()
        {
            // Win32_PrinterDriver.Name is "<driver>,<version>,<environment>"
            var list = new List<string>();
            foreach (var n in Names("SELECT Name FROM Win32_PrinterDriver", "Name"))
            {
                var comma = n.IndexOf(',');
                list.Add(comma >= 0 ? n.Substring(0, comma) : n);
            }
            return list;
        }

        [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern int InstallPrinterDriverFromPackage(string pszServer, string pszInfPath, string pszDriverName, string pszEnvironment, uint dwFlags);

        public string InstallDriver(string name)
        {
            try
            {
                var hr = InstallPrinterDriverFromPackage(null, null, name, null, 0);
                return hr == 0 ? null : "not in Windows' driver store (0x" + hr.ToString("x8") + ")";
            }
            catch (Exception e) { return e.GetType().Name; }
        }

        public string EnsurePort(string name, string ip)
        {
            try
            {
                if (Names("SELECT Name FROM Win32_TCPIPPrinterPort", "Name").Contains(name)) return null;
                using (var cls = new ManagementClass(Scope(), new ManagementPath("Win32_TCPIPPrinterPort"), null))
                using (var p = cls.CreateInstance())
                {
                    p["Name"] = name;
                    p["Protocol"] = 1; // RAW
                    p["HostAddress"] = ip;
                    p["PortNumber"] = 9100;
                    p["SNMPEnabled"] = false;
                    p.Put();
                }
                return null;
            }
            catch (Exception e) { return e.GetType().Name + ": " + e.Message; }
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct PRINTER_INFO_2
        {
            public string pServerName, pPrinterName, pShareName, pPortName, pDriverName, pComment, pLocation;
            public IntPtr pDevMode;
            public string pSepFile, pPrintProcessor, pDatatype, pParameters;
            public IntPtr pSecurityDescriptor;
            public uint Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, cJobs, AveragePPM;
        }

        [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr AddPrinter(string pName, uint level, [In] ref PRINTER_INFO_2 printer);

        [DllImport("winspool.drv", SetLastError = true)]
        static extern bool ClosePrinter(IntPtr h);

        const uint PRINTER_ATTRIBUTE_LOCAL = 0x40;

        public string AddQueue(string queue, string port, string driver)
        {
            var info = new PRINTER_INFO_2
            {
                pPrinterName = queue,
                pPortName = port,
                pDriverName = driver,
                pPrintProcessor = "winprint",
                pDatatype = "RAW",
                pComment = "GOLD FLOW Server",
                Attributes = PRINTER_ATTRIBUTE_LOCAL,
                Priority = 1,
                DefaultPriority = 1,
            };
            var h = AddPrinter(null, 2, ref info);
            if (h == IntPtr.Zero) return new Win32Exception(Marshal.GetLastWin32Error()).Message;
            ClosePrinter(h);
            return null;
        }
    }
}
