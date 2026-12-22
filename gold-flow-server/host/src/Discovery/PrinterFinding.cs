using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace GoldFlow.Server.Discovery
{
    /// <summary>One printer the discovery found. Read-only facts; nothing here is ever sent to a printer.</summary>
    public sealed class PrinterFinding
    {
        public string Name = "";
        public string Driver = "";
        public string Port = "";
        public string Ip = "";
        public string Model = "";
        public bool Shared;
        /// <summary>"seen only by user X": installed in that user's profile only, the service does not see it (spec §4)</summary>
        public string SeenOnlyBy = "";
        /// <summary>9100 / 631 found open on the network</summary>
        public List<int> OpenPorts = new List<int>();

        public string ToJson()
        {
            return "{\"name\":" + Json.Quote(Clip(Name, 120)) + ",\"driver\":" + Json.Quote(Clip(Driver, 120)) + ",\"port\":" + Json.Quote(Clip(Port, 80)) +
                ",\"ip\":" + Json.Quote(Ip) + ",\"model\":" + Json.Quote(Clip(Model, 160)) + ",\"shared\":" + (Shared ? "true" : "false") +
                ",\"seenOnlyBy\":" + Json.Quote(Clip(SeenOnlyBy, 80)) +
                ",\"openPorts\":[" + string.Join(",", OpenPorts.Select(p => p.ToString(CultureInfo.InvariantCulture))) + "]}";
        }

        /// <summary>text from a device or a user's profile: no control characters, bounded</summary>
        public static string Clip(string s, int max)
        {
            if (s == null) return "";
            var b = new StringBuilder(Math.Min(s.Length, max));
            foreach (var c in s)
            {
                if (b.Length >= max) break;
                b.Append(char.IsControl(c) ? ' ' : c);
            }
            return b.ToString().Trim();
        }
    }
}
