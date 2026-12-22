using System;
using System.Globalization;
using System.IO;

namespace GoldFlow.Server
{
    /// <summary>
    /// The host's own log, logs\host-YYYY-MM-DD.log, in the same line format as the Node core (app/src/log.mjs), UTF-8 without a BOM,
    /// rolled at 20 MB. The host writes only its own messages (no tokens or settings pass through it); the core's lines are redacted there.
    /// </summary>
    public sealed class HostLog
    {
        public const long FileBytes = 20L * 1024 * 1024;

        readonly string dir;
        readonly object gate = new object();

        public HostLog(string dir)
        {
            this.dir = dir;
            Directory.CreateDirectory(dir);
        }

        public static string Line(DateTimeOffset at, string level, string code, string message)
        {
            var stamp = at.ToString("yyyy-MM-dd'T'HH:mm:ss.fffzzz", CultureInfo.InvariantCulture);
            var msg = (message ?? "").Replace("\r\n", " ⏎ ").Replace("\n", " ⏎ ");
            return stamp + " " + level.PadRight(5) + " host  " + code + "  " + msg + "\n";
        }

        public void Write(string level, string code, string message)
        {
            var now = DateTimeOffset.Now;
            var line = Line(now, level, code, message);
            lock (gate)
            {
                try
                {
                    var day = now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                    var part = 0;
                    string path;
                    for (;;)
                    {
                        path = Path.Combine(dir, part == 0 ? "host-" + day + ".log" : "host-" + day + "." + part + ".log");
                        if (!File.Exists(path) || new FileInfo(path).Length + line.Length < FileBytes) break;
                        part++;
                    }
                    File.AppendAllText(path, line, ConfigFile.Utf8NoBom);
                }
                catch (Exception)
                {
                    // a full disk must not stop the service
                }
            }
        }

        public void Info(string code, string message) { Write("INFO", code, message); }
        public void Warn(string code, string message) { Write("WARN", code, message); }
        public void Error(string code, string message) { Write("ERROR", code, message); }
    }
}
