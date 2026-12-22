using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace GoldFlow.Server.Printing
{
    /// <summary>
    /// One driver print the core asks for (docs/specs/gold-flow-server.md §5, stage 9): the line
    /// {"t":"print","module":"print","id":…,"queue":…,"sha256":…,"copies":n}. Only the print module may ask; the pages are not on the
    /// line, they are the file &lt;data&gt;\cache\print\&lt;sha256&gt;, checked against its name before anything is drawn.
    /// </summary>
    public sealed class PrintRequest
    {
        public string Module;
        public string Id;
        public string Queue;
        public string Sha256;
        public int Copies;

        public const int MaxCopies = 20;
        static readonly Regex IdRe = new Regex("^[A-Za-z0-9-]{1,80}$");
        static readonly Regex ShaRe = new Regex("^[0-9a-f]{64}$");
        /// <summary>the modules that may print through a driver (stage 9: print; supplier-print comes with stage 12)</summary>
        public static readonly string[] Modules = { "print" };

        /// <summary>The request, or null when the line is not one this host takes (it is then dropped, never logged).</summary>
        public static PrintRequest Parse(string line)
        {
            if (line == null || !line.StartsWith("{\"t\":\"print\"", StringComparison.Ordinal)) return null;
            Dictionary<string, object> o;
            try { o = Json.ParseObject(line); }
            catch (FormatException) { return null; }
            var r = new PrintRequest { Module = Json.Str(o, "module"), Id = Json.Str(o, "id"), Queue = Json.Str(o, "queue"), Sha256 = Json.Str(o, "sha256") };
            object c;
            r.Copies = o.TryGetValue("copies", out c) && c is double ? (int)(double)c : 0;
            if (!Modules.Contains(r.Module) || r.Id == null || !IdRe.IsMatch(r.Id) || r.Sha256 == null || !ShaRe.IsMatch(r.Sha256)) return null;
            if (r.Copies < 1 || r.Copies > MaxCopies || !QueueOk(r.Queue)) return null;
            return r;
        }

        /// <summary>a queue name from the site is data: not empty, short, no control characters, not a share on another computer</summary>
        public static bool QueueOk(string q)
        {
            return !string.IsNullOrWhiteSpace(q) && q.Length <= 200 && !q.Any(char.IsControl) && !q.StartsWith("\\\\", StringComparison.Ordinal);
        }

        /// <summary>the reply line to the core's stdin</summary>
        public static string Reply(PrintRequest r, string error)
        {
            return "{\"t\":\"print-result\",\"module\":" + Json.Quote(r.Module) + ",\"id\":" + Json.Quote(r.Id) + ",\"ok\":" + (error == null ? "true" : "false") +
                   ",\"error\":" + Json.Quote(error ?? "") + "}";
        }
    }

    /// <summary>The pages of one job: PNG images, each a whole A4 page (the site rasterizes them, as for the old agent).</summary>
    public sealed class PageDocument
    {
        public string Title;
        public List<byte[]> Pages = new List<byte[]>();

        public const int MaxPages = 60;
        public const long MaxBytes = 60L * 1024 * 1024;
        static readonly byte[] Png = { 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a };

        /// <summary>The spool file of a request: &lt;data&gt;\cache\print\&lt;sha256&gt; (the module wrote it, the host only reads it).</summary>
        public static string FileOf(string dataDir, PrintRequest r)
        {
            return Path.Combine(dataDir, "cache", "print", r.Sha256);
        }

        /// <summary>The document, or null and the reason ("file", "payload"): the bytes must match their name, every page must be a PNG.</summary>
        public static PageDocument Load(string file, string sha256, out string why)
        {
            why = null;
            byte[] bytes;
            try
            {
                var info = new FileInfo(file);
                if (!info.Exists || info.Length > MaxBytes * 2) { why = "file"; return null; }
                bytes = File.ReadAllBytes(file);
            }
            catch (IOException) { why = "file"; return null; }
            catch (UnauthorizedAccessException) { why = "file"; return null; }
            using (var h = SHA256.Create())
            {
                var hex = string.Concat(h.ComputeHash(bytes).Select(b => b.ToString("x2")));
                if (hex != sha256) { why = "file"; return null; }
            }
            return Parse(Encoding.UTF8.GetString(bytes), out why);
        }

        public static PageDocument Parse(string json, out string why)
        {
            why = "payload";
            Dictionary<string, object> o;
            try { o = Json.ParseObject(json); }
            catch (FormatException) { return null; }
            object pages;
            if (!o.TryGetValue("pages", out pages) || !(pages is List<object>)) return null;
            var list = (List<object>)pages;
            if (list.Count < 1 || list.Count > MaxPages) return null;
            var doc = new PageDocument { Title = Clean(Json.Str(o, "title")) };
            long total = 0;
            foreach (var p in list)
            {
                var s = p as string;
                if (string.IsNullOrEmpty(s)) return null;
                byte[] png;
                try { png = Convert.FromBase64String(s); }
                catch (FormatException) { return null; }
                if (png.Length < Png.Length || !png.Take(Png.Length).SequenceEqual(Png)) return null;
                total += png.Length;
                if (total > MaxBytes) return null;
                doc.Pages.Add(png);
            }
            why = null;
            return doc;
        }

        static string Clean(string t)
        {
            if (string.IsNullOrWhiteSpace(t)) return "GOLD FLOW";
            var s = new string(t.Where(c => !char.IsControl(c)).ToArray()).Trim();
            return s.Length == 0 ? "GOLD FLOW" : s.Length > 120 ? s.Substring(0, 120) : s;
        }
    }

    /// <summary>What actually draws on a printer. Tests use a stand-in; the service uses WindowsDriverPrinter.</summary>
    public interface IDriverPrinter
    {
        /// <summary>true when the service account sees this queue (installed for the machine, not for one user only)</summary>
        bool Sees(string queue);
        /// <summary>prints; null when done, else a short reason</summary>
        string Print(string queue, PageDocument doc, int copies);
    }

    /// <summary>
    /// The driver print of the old agent's Print-Pages (public/print-agent/netiv-print-agent.ps1): System.Drawing.Printing, no dialog
    /// (StandardPrintController), each PNG drawn over the whole physical page with the hard margins taken back. Never to a file: a
    /// queue that would ask for a file name (PDF, XPS, OneNote) or a Windows fax queue is refused, the service has no screen to ask on.
    /// </summary>
    public sealed class WindowsDriverPrinter : IDriverPrinter
    {
        static readonly string[] Refused = { "print to pdf", "xps document writer", "onenote", "send to onenote" };

        public static bool RefusedQueue(string queue)
        {
            var q = (queue ?? "").ToLowerInvariant();
            return Refused.Any(x => q.Contains(x)) || q == "fax";
        }

        public bool Sees(string queue)
        {
            if (RefusedQueue(queue)) return false;
            try
            {
                var s = new System.Drawing.Printing.PrinterSettings { PrinterName = queue };
                return s.IsValid;
            }
            catch (Exception) { return false; }
        }

        public string Print(string queue, PageDocument doc, int copies)
        {
            if (!Sees(queue)) return "not-seen";
            var images = new List<System.Drawing.Image>();
            try
            {
                foreach (var p in doc.Pages) images.Add(System.Drawing.Image.FromStream(new MemoryStream(p)));
                using (var d = new System.Drawing.Printing.PrintDocument())
                {
                    d.PrinterSettings.PrinterName = queue;
                    d.PrinterSettings.Copies = (short)Math.Max(1, Math.Min(PrintRequest.MaxCopies, copies));
                    d.DocumentName = doc.Title;
                    d.OriginAtMargins = false;
                    d.PrintController = new System.Drawing.Printing.StandardPrintController();
                    var i = 0;
                    d.PrintPage += (sender, e) =>
                    {
                        e.Graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        var b = e.PageBounds;
                        e.Graphics.DrawImage(images[i], -e.PageSettings.HardMarginX, -e.PageSettings.HardMarginY, b.Width, b.Height);
                        i++;
                        e.HasMorePages = i < images.Count;
                    };
                    d.Print();
                }
                return null;
            }
            catch (Exception e)
            {
                // the type only: an exception's text can carry a path or a queue's settings
                return "print-failed: " + e.GetType().Name;
            }
            finally
            {
                foreach (var img in images) img.Dispose();
            }
        }
    }

    /// <summary>
    /// The host's side of a driver print: one job at a time on its own thread (a slow driver never blocks the core's lines), the file
    /// checked, the queue checked, printed, and the answer sent back. The log has the job id and the result, never the pages or the queue's
    /// settings.
    /// </summary>
    public sealed class DriverPrintService : IDisposable
    {
        readonly string dataDir;
        readonly IDriverPrinter printer;
        readonly HostLog log;
        readonly Queue<KeyValuePair<PrintRequest, Action<string>>> queue = new Queue<KeyValuePair<PrintRequest, Action<string>>>();
        readonly object gate = new object();
        readonly Thread worker;
        volatile bool stopping;

        /// <summary>at most this many jobs wait; more are answered "busy" at once (the module then reports the job as failed, not unknown)</summary>
        public const int MaxWaiting = 20;

        public DriverPrintService(string dataDir, IDriverPrinter printer, HostLog log)
        {
            this.dataDir = dataDir;
            this.printer = printer;
            this.log = log;
            worker = new Thread(Work) { IsBackground = true, Name = "driver-print" };
            worker.Start();
        }

        /// <summary>a line from the core; a line that is not a valid request is dropped</summary>
        public bool Offer(string line, Action<string> reply)
        {
            var r = PrintRequest.Parse(line);
            if (r == null) return false;
            lock (gate)
            {
                if (queue.Count >= MaxWaiting)
                {
                    reply(PrintRequest.Reply(r, "busy"));
                    return true;
                }
                queue.Enqueue(new KeyValuePair<PrintRequest, Action<string>>(r, reply));
                Monitor.Pulse(gate);
            }
            return true;
        }

        /// <summary>one job, without the thread: what the worker does (and what the tests call)</summary>
        public string Handle(PrintRequest r)
        {
            string why;
            var doc = PageDocument.Load(PageDocument.FileOf(dataDir, r), r.Sha256, out why);
            if (doc == null) return why;
            if (!printer.Sees(r.Queue)) return "not-seen";
            return printer.Print(r.Queue, doc, r.Copies);
        }

        void Work()
        {
            while (!stopping)
            {
                KeyValuePair<PrintRequest, Action<string>> next;
                lock (gate)
                {
                    while (queue.Count == 0 && !stopping) Monitor.Wait(gate, 1000);
                    if (stopping) return;
                    next = queue.Dequeue();
                }
                string error;
                try { error = Handle(next.Key); }
                catch (Exception e) { error = "print-failed: " + e.GetType().Name; }
                if (log != null)
                {
                    if (error == null) log.Info("DRIVER_PRINTED", "job " + next.Key.Id + ": " + next.Key.Copies + " cop" + (next.Key.Copies == 1 ? "y" : "ies"));
                    else log.Warn("DRIVER_PRINT_FAILED", "job " + next.Key.Id + ": " + error);
                }
                try { next.Value(PrintRequest.Reply(next.Key, error)); }
                catch (Exception) { /* the core is gone: the module reports the job as unknown after its wait */ }
            }
        }

        public void Dispose()
        {
            stopping = true;
            lock (gate) Monitor.PulseAll(gate);
        }
    }
}
