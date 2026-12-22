using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using GoldFlow.Server.Printing;

namespace GoldFlow.Server.Tests
{
    /// <summary>The driver print of the print module (spec §5, stage 9): portable tests with a stand-in printer. No real printer is used.</summary>
    public static class PrintTests
    {
        sealed class FakePrinter : IDriverPrinter
        {
            public readonly HashSet<string> Queues = new HashSet<string>();
            public readonly List<string> Printed = new List<string>();
            public bool Sees(string queue) { return Queues.Contains(queue); }
            public string Print(string queue, PageDocument doc, int copies)
            {
                Printed.Add(queue + "|" + doc.Title + "|" + doc.Pages.Count + "|" + copies);
                return null;
            }
        }

        static readonly byte[] PngHead = { 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13 };

        static string Doc(int pages, string title = "תעודה 123")
        {
            var b64 = Convert.ToBase64String(PngHead);
            return "{\"title\":" + Json.Quote(title) + ",\"pages\":[" + string.Join(",", Enumerable.Repeat(Json.Quote(b64), pages)) + "]}";
        }

        static string Sha(byte[] b)
        {
            using (var h = SHA256.Create()) return string.Concat(h.ComputeHash(b).Select(x => x.ToString("x2")));
        }

        /// <summary>a data folder with one spool file; returns its sha256</summary>
        static string Spool(string dataDir, string json)
        {
            var bytes = Encoding.UTF8.GetBytes(json);
            var sha = Sha(bytes);
            Directory.CreateDirectory(Path.Combine(dataDir, "cache", "print"));
            File.WriteAllBytes(Path.Combine(dataDir, "cache", "print", sha), bytes);
            return sha;
        }

        static string Line(string module, string id, string queue, string sha, int copies)
        {
            return "{\"t\":\"print\",\"module\":" + Json.Quote(module) + ",\"id\":" + Json.Quote(id) + ",\"queue\":" + Json.Quote(queue) + ",\"sha256\":" + Json.Quote(sha) + ",\"copies\":" + copies + "}";
        }

        public static void All(Runner r)
        {
            var sha0 = new string('a', 64);
            r.Run("print request: only the print module, a job id, a sha256, 1..20 copies and a plain local queue name", () =>
            {
                var ok = PrintRequest.Parse(Line("print", "job-1", "Lexmark Office", sha0, 2));
                Assert.True(ok != null, "a good request");
                Assert.Equal("Lexmark Office", ok.Queue, "queue");
                Assert.Equal(2, ok.Copies, "copies");
                Assert.Null(PrintRequest.Parse(Line("whatsapp", "job-1", "Lexmark Office", sha0, 1)), "another module may not print");
                Assert.Null(PrintRequest.Parse(Line("print", "job 1;", "Lexmark Office", sha0, 1)), "an id with other characters");
                Assert.Null(PrintRequest.Parse(Line("print", "job-1", "Lexmark Office", "../../x", 1)), "a path in place of the sha256");
                Assert.Null(PrintRequest.Parse(Line("print", "job-1", "\\\\OTHER-PC\\share", sha0, 1)), "a queue on another computer");
                Assert.Null(PrintRequest.Parse(Line("print", "job-1", "A\u0001B", sha0, 1)), "control characters");
                Assert.Null(PrintRequest.Parse(Line("print", "job-1", "Lexmark Office", sha0, 0)), "no copies");
                Assert.Null(PrintRequest.Parse(Line("print", "job-1", "Lexmark Office", sha0, 21)), "too many copies");
                Assert.Null(PrintRequest.Parse("{\"t\":\"print\",broken"), "a broken line");
                Assert.Null(PrintRequest.Parse("{\"t\":\"state\"}"), "not a print line");
                var reply = Json.ParseObject(PrintRequest.Reply(ok, "not-seen"));
                Assert.Equal("print-result", Json.Str(reply, "t"), "reply kind");
                Assert.Equal(false, (bool)reply["ok"], "reply ok");
                Assert.Equal("not-seen", Json.Str(reply, "error"), "reply error");
                Assert.Equal(true, (bool)Json.ParseObject(PrintRequest.Reply(ok, null))["ok"], "done");
            });

            r.Run("page document: every page a PNG, at most 60, and the file must match its sha256 name", () =>
            {
                string why;
                var d = PageDocument.Parse(Doc(3), out why);
                Assert.True(d != null && d.Pages.Count == 3, "three pages");
                Assert.Equal("תעודה 123", d.Title, "title");
                Assert.Null(PageDocument.Parse(Doc(61), out why), "61 pages");
                Assert.Null(PageDocument.Parse("{\"pages\":[]}", out why), "no page");
                Assert.Null(PageDocument.Parse("{\"pages\":[" + Json.Quote(Convert.ToBase64String(Encoding.ASCII.GetBytes("%PDF-1.4 not a png"))) + "]}", out why), "a PDF is not a page");
                Assert.Equal("payload", why, "why");
                Assert.Equal("GOLD FLOW", PageDocument.Parse(Doc(1, "\u0001\u0002"), out why).Title, "a title of control characters only");

                var dir = Path.Combine(Path.GetTempPath(), "gf-print-" + Guid.NewGuid().ToString("N"));
                try
                {
                    var sha = Spool(dir, Doc(2));
                    var req = PrintRequest.Parse(Line("print", "job-2", "Q", sha, 1));
                    Assert.True(PageDocument.Load(PageDocument.FileOf(dir, req), sha, out why) != null, "loaded: " + why);
                    File.AppendAllText(PageDocument.FileOf(dir, req), " ");
                    Assert.Null(PageDocument.Load(PageDocument.FileOf(dir, req), sha, out why), "changed after it was written");
                    Assert.Equal("file", why, "why");
                    Assert.Null(PageDocument.Load(Path.Combine(dir, "missing"), sha, out why), "missing");
                }
                finally { Directory.Delete(dir, true); }
            });

            r.Run("the service prints only a queue the service sees; a queue seen by one user only, PDF and XPS writers are refused", () =>
            {
                var dir = Path.Combine(Path.GetTempPath(), "gf-print-" + Guid.NewGuid().ToString("N"));
                var p = new FakePrinter();
                p.Queues.Add("Lexmark Office");
                var svc = new DriverPrintService(dir, p, null);
                try
                {
                    var sha = Spool(dir, Doc(2, "שלט"));
                    Assert.Null(svc.Handle(PrintRequest.Parse(Line("print", "j1", "Lexmark Office", sha, 3))), "printed");
                    Assert.Equal("Lexmark Office|שלט|2|3", p.Printed.Single(), "what was printed");
                    Assert.Equal("not-seen", svc.Handle(PrintRequest.Parse(Line("print", "j2", "Lexmark Universal Fax", sha, 1))), "the fax queue of one user");
                    Assert.Equal("file", svc.Handle(PrintRequest.Parse(Line("print", "j3", "Lexmark Office", sha0, 1))), "no such file");
                    Assert.Equal(1, p.Printed.Count, "nothing else printed");

                    Assert.True(WindowsDriverPrinter.RefusedQueue("Microsoft Print to PDF"), "PDF asks for a file name");
                    Assert.True(WindowsDriverPrinter.RefusedQueue("Microsoft XPS Document Writer"), "XPS");
                    Assert.True(WindowsDriverPrinter.RefusedQueue("Fax"), "the Windows fax");
                    Assert.True(!WindowsDriverPrinter.RefusedQueue("Lexmark Office"), "a printer");

                    // the thread: an offered line is answered on the reply
                    var answers = new List<string>();
                    var got = new ManualResetEventSlim();
                    Assert.True(svc.Offer(Line("print", "j4", "Lexmark Office", sha, 1), a => { lock (answers) answers.Add(a); got.Set(); }), "taken");
                    Assert.True(!svc.Offer("{\"t\":\"print\",\"module\":\"monitor\"}", a => { }), "not a request: dropped");
                    Assert.True(got.Wait(5000), "answered");
                    Assert.Equal(true, (bool)Json.ParseObject(answers.Single())["ok"], "ok");
                }
                finally
                {
                    svc.Dispose();
                    Directory.Delete(dir, true);
                }
            });

            r.Run("the core's print line reaches the host's handler; other lines do not", () =>
            {
                var o = new HostOptions { DataDir = Path.GetTempPath() };
                var core = new NodeCore(o, null, null);
                var seen = new List<string>();
                core.PrintRequested = l => seen.Add(l);
                core.OnLine(Line("print", "j", "Q", sha0, 1));
                core.OnLine("{\"t\":\"state\",\"modules\":{}}");
                Assert.Equal(1, seen.Count, "one print line");
                Assert.True(core.LatestState != null, "the state line is still the state");
            });
        }
    }
}
