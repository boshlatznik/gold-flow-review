using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;

namespace GoldFlow.Server
{
    /// <summary>
    /// The Node core child (app/src/core.mjs, bundled): started inside the Job Object, its state lines read from stdout, restarted with a
    /// backoff from 10 s to 5 minutes when it exits, and stopped by closing its stdin (it stops its modules and exits), then killed if
    /// it has not exited in time. Settings reach it through the environment, never the command line (§9).
    /// </summary>
    public sealed class NodeCore
    {
        readonly HostOptions o;
        readonly JobObject job;
        readonly HostLog log;
        readonly object gate = new object();
        Process proc;
        Timer restartTimer;
        DateTime startedAt;
        int delayMs;
        volatile bool stopping;
        volatile string latestState;

        public int Restarts;
        public string LastExit;

        public NodeCore(HostOptions o, JobObject job, HostLog log)
        {
            this.o = o;
            this.job = job;
            this.log = log;
            delayMs = o.RestartFirstMs;
        }

        /// <summary>The core's last state line (JSON), or null before the first one.</summary>
        public string LatestState { get { return latestState; } }

        readonly System.Collections.Generic.Dictionary<string, string> qr = new System.Collections.Generic.Dictionary<string, string>();

        /// <summary>
        /// The codes to scan the modules show now (the WhatsApp link), as the core's lines {"t":"qr","module":…,"rows":[…]}. Kept in memory
        /// only, never logged; given only to the pipe's "qr" verb (Administrators and the service). Gone when the core exits.
        /// </summary>
        public string QrJson()
        {
            lock (qr)
            {
                var b = new System.Text.StringBuilder("{\"t\":\"qr\",\"modules\":{");
                var first = true;
                foreach (var kv in qr)
                {
                    if (!first) b.Append(',');
                    first = false;
                    b.Append(Json.Quote(kv.Key)).Append(':').Append(kv.Value);
                }
                return b.Append("}}").ToString();
            }
        }

        /// <summary>
        /// The core asks for a release (the site's "latest" from hello): {"t":"update","manifestUrl":"https://…/manifest.json"}. The host
        /// checks the source and, above all, the signature before it uses anything (HostRuntime.ApplyUpdate).
        /// </summary>
        public Action<string> UpdateRequested;

        /// <summary>
        /// The print module asks for a driver print: {"t":"print",…} (Printing/DriverPrint.cs checks it and answers with SendLine). The line
        /// carries no pages, only the sha256 of a file in the data folder.
        /// </summary>
        public Action<string> PrintRequested;

        /// <summary>
        /// The ERP core asks for a read of Hashavshevet: {"t":"sql","module":…,"id":…,"sql":…,"params":{…}} (stage 14). Only the ERP
        /// service sets this (ErpRuntime → ErpSqlBridge); in the main service it stays null and such a line is dropped. Never logged.
        /// </summary>
        public Action<string> SqlRequested;

        /// <summary>
        /// One line on the core's stdin, now: the answer to a driver print (stage 9) or to a read of Hashavshevet (stage 14). Not kept for
        /// a restart, unlike the token. (Both stages added one; the integration keeps this one.)
        /// </summary>
        public void SendLine(string line) { Send(line); }

        /// <summary>One line from the core: a state line is kept as the latest state, a qr line updates the codes to scan.</summary>
        public void OnLine(string line)
        {
            if (line == null) return;
            if (line.StartsWith("{\"t\":\"state\"", StringComparison.Ordinal)) { latestState = line; return; }
            if (line.StartsWith("{\"t\":\"print\"", StringComparison.Ordinal))
            {
                var h = PrintRequested;
                if (h != null) h(line);
                return;
            }
            if (line.StartsWith("{\"t\":\"sql\"", StringComparison.Ordinal))
            {
                var h = SqlRequested;
                if (h != null) h(line);
                return;
            }
            if (line.StartsWith("{\"t\":\"update\"", StringComparison.Ordinal))
            {
                try
                {
                    var url = Json.Str(Json.ParseObject(line), "manifestUrl");
                    var h = UpdateRequested;
                    if (url != null && h != null) h(url);
                }
                catch (FormatException) { }
                return;
            }
            if (!line.StartsWith("{\"t\":\"qr\"", StringComparison.Ordinal)) return;
            try
            {
                var o = Json.ParseObject(line);
                var module = Json.Str(o, "module");
                if (string.IsNullOrEmpty(module)) return;
                object rows;
                lock (qr)
                {
                    if (o.TryGetValue("rows", out rows) && rows is System.Collections.Generic.List<object> && ((System.Collections.Generic.List<object>)rows).Count > 0)
                        qr[module] = "{\"rows\":" + Json.Array(((System.Collections.Generic.List<object>)rows).OfType<string>()) + "}";
                    else qr.Remove(module);
                }
            }
            catch (FormatException)
            {
                // a broken line is dropped, never logged: it may hold a code to scan
            }
        }

        public int? Pid
        {
            get
            {
                var p = proc;
                try { return p != null && !p.HasExited ? p.Id : (int?)null; }
                catch (InvalidOperationException) { return null; }
            }
        }

        public string CorePath { get { return Path.Combine(o.AppDir, "core.mjs"); } }

        readonly object stdinGate = new object();
        volatile string tokenLine;

        /// <summary>
        /// The site token for the modules that call the site, as one stdin line {"t":"token","token":…,"site":…,"expiresAt":…}. Kept in
        /// memory only and given again whenever the core restarts. Never logged (the core logs nothing it reads on stdin).
        /// </summary>
        public void SetToken(string line)
        {
            tokenLine = line;
            Send(line);
        }

        readonly System.Collections.Generic.Dictionary<string, string> secretLines = new System.Collections.Generic.Dictionary<string, string>();

        /// <summary>
        /// A module's own secret line {"t":"secret","module":…,"name":…,"value":{…}}: given at every start, memory only, never logged. One
        /// line per module (the WhatsApp key, the offline page's code hash); a new line for a module replaces its old one.
        /// </summary>
        public void SetSecret(string line, string module = null)
        {
            lock (secretLines) secretLines[module ?? Json.Str(Json.ParseObject(line), "module") ?? ""] = line;
            Send(line);
        }

        void Send(string line)
        {
            var p = proc;
            if (p == null || line == null) return;
            try
            {
                lock (stdinGate)
                {
                    p.StandardInput.WriteLine(line);
                    p.StandardInput.Flush();
                }
            }
            catch (Exception)
            {
                // the core is going away: it gets the token again when it restarts
            }
        }

        public void Start()
        {
            lock (gate)
            {
                if (stopping) return;
                var psi = new ProcessStartInfo(o.NodePath)
                {
                    Arguments = "\"" + CorePath + "\"",
                    WorkingDirectory = o.AppDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = ConfigFile.Utf8NoBom,
                    StandardErrorEncoding = ConfigFile.Utf8NoBom,
                };
                psi.EnvironmentVariables["GF_DATA_DIR"] = o.DataDir;
                // which service this core belongs to: "erp" starts only the ERP modules, the main service never starts them (§2)
                psi.EnvironmentVariables["GF_SERVICE"] = o.CoreService;
                var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
                p.OutputDataReceived += (s, e) =>
                {
                    OnLine(e.Data);
                };
                p.ErrorDataReceived += (s, e) =>
                {
                    if (!string.IsNullOrEmpty(e.Data)) log.Warn("CORE_STDERR", e.Data.Length > 2000 ? e.Data.Substring(0, 2000) : e.Data);
                };
                p.Exited += (s, e) => OnExited(p);
                try
                {
                    p.Start();
                }
                catch (Exception e)
                {
                    LastExit = "could not start " + o.NodePath + ": " + e.Message;
                    log.Error("CORE_START_FAILED", LastExit);
                    Schedule();
                    return;
                }
                // at once, before the core starts its modules: everything it starts is in the job from then on
                try
                {
                    job.Assign(p);
                }
                catch (Exception e)
                {
                    log.Error("JOB_ASSIGN_FAILED", e.Message);
                    try { p.Kill(); } catch (Exception) { }
                    LastExit = "could not put the core in the job object: " + e.Message;
                    Schedule();
                    return;
                }
                proc = p;
                startedAt = DateTime.UtcNow;
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                log.Info("CORE_START", "pid " + p.Id + ", " + CorePath);
                Send(tokenLine);
                string[] secrets;
                lock (secretLines) secrets = new System.Collections.Generic.List<string>(secretLines.Values).ToArray();
                foreach (var line in secrets) Send(line);
            }
        }

        void OnExited(Process p)
        {
            lock (gate)
            {
                if (stopping || p != proc) return;
                int code;
                try { code = p.ExitCode; } catch (InvalidOperationException) { code = -1; }
                LastExit = "exited with code " + code;
                lock (qr) qr.Clear();
                log.Error("CORE_EXITED", LastExit);
                EventLogSink.Write(EventLogEntryType.Warning, EventLogSink.CoreExited, "GOLD FLOW Server: the Node core " + LastExit + "; it is restarted.");
                proc = null;
                // a core that ran a minute before failing starts again from the first wait
                if ((DateTime.UtcNow - startedAt).TotalMilliseconds >= 60000) delayMs = o.RestartFirstMs;
                Schedule();
            }
        }

        void Schedule()
        {
            var wait = delayMs;
            delayMs = Math.Min(Math.Max(delayMs * 2, o.RestartFirstMs), o.RestartMaxMs);
            Restarts++;
            if (restartTimer != null) restartTimer.Dispose();
            restartTimer = new Timer(_ => Start(), null, wait, Timeout.Infinite);
        }

        /// <summary>Close stdin (the core stops its modules and exits), wait, then kill. The job closing afterwards is the last word.</summary>
        public void Stop(int waitMs)
        {
            Process p;
            lock (gate)
            {
                stopping = true;
                if (restartTimer != null) restartTimer.Dispose();
                p = proc;
            }
            if (p == null) return;
            try
            {
                p.StandardInput.Close();
                if (!p.WaitForExit(waitMs)) p.Kill();
            }
            catch (Exception e)
            {
                log.Warn("CORE_STOP", e.Message);
            }
        }
    }
}
