using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;

namespace GoldFlow.Server
{
    /// <summary>
    /// The local status pipe \\.\pipe\GoldFlowServer (docs/specs/gold-flow-server.md §6, §9). There is no HTTP port, not even on
    /// localhost. The ACL lets in Administrators (the status window runs elevated) and the service's own SID, and denies every network
    /// logon, so the pipe cannot be opened from another machine. One request line in, one JSON line out; the verbs are a fixed list
    /// (StatusHandler) and anything else is refused and logged.
    /// </summary>
    public sealed class StatusPipe : IDisposable
    {
        public const int MaxRequestChars = 2048;

        readonly string name;
        readonly PipeSecurity security;
        readonly Func<string, string> handle;
        readonly Action<string> log;
        Thread thread;
        volatile bool stopping;

        /// <param name="clients">others that may ask (read and write, never more): the ERP pipe lets the main service in</param>
        public StatusPipe(string name, SecurityIdentifier serviceSid, Func<string, string> handle, Action<string> log, SecurityIdentifier[] clients = null)
        {
            this.name = name;
            this.handle = handle;
            this.log = log ?? (_ => { });
            security = BuildSecurity(serviceSid, clients);
        }

        /// <summary>Administrators and the service SID only (and the clients given); every network logon denied.</summary>
        public static PipeSecurity BuildSecurity(SecurityIdentifier serviceSid, SecurityIdentifier[] clients = null)
        {
            var ps = new PipeSecurity();
            ps.SetAccessRuleProtection(true, false);
            ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
            ps.AddAccessRule(new PipeAccessRule(AclCheck.Administrators, PipeAccessRights.ReadWrite, AccessControlType.Allow));
            ps.AddAccessRule(new PipeAccessRule(serviceSid, PipeAccessRights.FullControl, AccessControlType.Allow));
            if (clients != null)
                foreach (var c in clients)
                    if (c != null && c != serviceSid) ps.AddAccessRule(new PipeAccessRule(c, PipeAccessRights.ReadWrite, AccessControlType.Allow));
            return ps;
        }

        public PipeSecurity Security { get { return security; } }

        public void Start()
        {
            thread = new Thread(Loop) { IsBackground = true, Name = "status-pipe" };
            thread.Start();
        }

        void Loop()
        {
            while (!stopping)
            {
                try
                {
                    using (var server = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.None, 4096, 4096, security))
                    {
                        server.WaitForConnection();
                        if (stopping) break;
                        Serve(server);
                    }
                }
                catch (Exception e)
                {
                    if (stopping) break;
                    log("pipe error: " + e.GetType().Name + ": " + e.Message);
                    Thread.Sleep(1000);
                }
            }
        }

        void Serve(NamedPipeServerStream server)
        {
            var reader = new StreamReader(server, ConfigFile.Utf8NoBom, false, 1024, true);
            var writer = new StreamWriter(server, ConfigFile.Utf8NoBom, 4096, true) { AutoFlush = true };
            var line = ReadLine(reader);
            string answer;
            try
            {
                answer = handle(line);
            }
            catch (Exception e)
            {
                answer = "{\"error\":" + Json.Quote("internal: " + e.GetType().Name) + "}";
            }
            writer.WriteLine(answer);
            try
            {
                server.WaitForPipeDrain();
            }
            catch (IOException)
            {
                // the client went away
            }
        }

        /// <summary>One line, at most MaxRequestChars: a longer request is cut and then refused as unknown.</summary>
        static string ReadLine(StreamReader reader)
        {
            var buf = new char[MaxRequestChars + 1];
            var n = 0;
            while (n < buf.Length)
            {
                var c = reader.Read();
                if (c < 0 || c == '\n') break;
                buf[n++] = (char)c;
            }
            return new string(buf, 0, n).TrimEnd('\r');
        }

        public void Dispose()
        {
            if (stopping) return;
            stopping = true;
            // wake the waiting server
            try
            {
                using (var c = new NamedPipeClientStream(".", name, PipeDirection.InOut))
                    c.Connect(500);
            }
            catch (Exception)
            {
                // nobody was waiting
            }
            if (thread != null) thread.Join(2000);
        }

        /// <summary>Ask the pipe one verb (the CLI `status`, the tests, later the status window).</summary>
        public static string Query(string name, string verb, int timeoutMs = 5000)
        {
            using (var client = new NamedPipeClientStream(".", name, PipeDirection.InOut))
            {
                client.Connect(timeoutMs);
                var writer = new StreamWriter(client, ConfigFile.Utf8NoBom, 1024, true) { AutoFlush = true };
                writer.WriteLine(verb);
                var reader = new StreamReader(client, ConfigFile.Utf8NoBom, false, 4096, true);
                return reader.ReadLine();
            }
        }
    }

    /// <summary>The pipe's whole vocabulary. Nothing here runs anything: it only reads state.</summary>
    public sealed class StatusHandler
    {
        public static readonly string[] Verbs = { "ping", "state", "qr" };

        readonly Func<string> state;
        readonly Action<string> refused;
        readonly Func<string> qr;

        /// <param name="qr">the codes to scan now (the WhatsApp link), drawn by the status window; never logged</param>
        public StatusHandler(Func<string> state, Action<string> refused, Func<string> qr = null)
        {
            this.state = state;
            this.refused = refused ?? (_ => { });
            this.qr = qr ?? (() => "{\"t\":\"qr\",\"modules\":{}}");
        }

        public string Handle(string request)
        {
            var verb = (request ?? "").Trim();
            if (verb == "ping") return "{\"pong\":true}";
            if (verb == "state") return state();
            if (verb == "qr") return qr();
            var shown = verb.Length > 40 ? verb.Substring(0, 40) + "…" : verb;
            refused(shown);
            return "{\"error\":" + Json.Quote("unknown verb: " + shown) + ",\"verbs\":" + Json.Array(Verbs) + "}";
        }
    }
}
