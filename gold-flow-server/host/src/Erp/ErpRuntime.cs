using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.ServiceProcess;

namespace GoldFlow.Server.Erp
{
    /// <summary>
    /// The GoldFlowErp service ("GOLD FLOW Hashavshevet", docs/specs/gold-flow-server.md §2): the same exe with `erp-service`, run by the
    /// Service Control Manager as the Hashavshevet account, never as the main service's account and never as SYSTEM. It runs one
    /// module, erp-hashavshevet, in this version its discovery part (stage 13) and its queries part in watch mode (stage 14), both read only.
    ///   1. the start check of its own root (SYSTEM, Administrators and this account on every file; no config with a BOM);
    ///   2. the Windows facts (ErpProbe: registry, uninstall entries, the main program, the SQL instances and their service state);
    ///   3. its own core.json with those facts in the module's settings, and the Node core in a Job Object (GF_SERVICE=erp: the core
    ///      starts nothing but the ERP modules);
    ///   4. the pipe \\.\pipe\GoldFlowErp: Administrators and the main service (LocalService) may ask "state" and "log-tail", and the
    ///      main service hands it the site token ("site-token", stage 14: this account cannot sign with the device key). Nothing else;
    ///      the main service cannot make it run SQL or a file. The token is used only against the site written in erp.json at setup;
    ///   5. the module's reads of Hashavshevet (ErpSqlBridge, ErpSql.cs): one guarded SELECT at a time, as the old script's identity
    ///      (its goldflow_read login when hash-query.json has one), in a transaction that is always rolled back;
    ///   6. the one write (the owner 13.12, path B; ErpAccounts.cs): a new customer account in dbo.Accounts, when the site asks for one, by a
    ///      fixed statement built in this host, as this service's Windows account, in one transaction read back before it commits.
    /// Every 6 hours the facts are read again; when they changed, the core starts again with them.
    /// It runs the package's own bundle: the signed releases of the Node core are kept in the main service's folder, where this account
    /// has no right (§2). A new Hashavshevet part reaches this service with the package.
    /// </summary>
    public sealed class ErpRuntime : IDisposable
    {
        readonly HostOptions o;
        readonly HostOptions erp;
        readonly SecurityIdentifier me;
        readonly IErpSource source;
        HostLog log;
        JobObject job;
        NodeCore core;
        StatusPipe pipe;
        System.Threading.Timer probeTimer;
        DateTimeOffset startedAt;
        List<string> red = new List<string>();
        string factsJson;
        int refused;
        ErpSqlBridge sql;
        SqlRunner runner;
        volatile string siteToken;
        string site;

        public static readonly TimeSpan ProbeEvery = TimeSpan.FromHours(6);

        public ErpRuntime(HostOptions o, IErpSource source = null, SecurityIdentifier me = null)
        {
            this.o = o;
            this.source = source ?? new WindowsErpSource();
            this.me = me ?? WindowsIdentity.GetCurrent().User;
            erp = OptionsFor(o);
        }

        /// <summary>The ERP core's options: its own root as the data folder, its own pipe, the package's bundle.</summary>
        public static HostOptions OptionsFor(HostOptions o)
        {
            return new HostOptions
            {
                Command = "erp-service",
                ServiceName = ErpConfig.ServiceName,
                ProgramDir = o.ProgramDir,
                AppDir = o.AppDir,
                NodePath = o.NodePath,
                DataDir = o.ErpDir,
                ErpDir = o.ErpDir,
                PipeName = o.ErpPipe,
                ErpPipe = o.ErpPipe,
                Packaged = o.Packaged,
                RestartFirstMs = o.RestartFirstMs,
                RestartMaxMs = o.RestartMaxMs,
                CoreService = "erp",
            };
        }

        public IList<string> Red { get { return red; } }

        public void Start()
        {
            startedAt = DateTimeOffset.Now;
            Directory.CreateDirectory(erp.ConfigDir);
            Directory.CreateDirectory(erp.LogDir);
            log = new HostLog(erp.LogDir);
            log.Info("ERP_START", "GOLD FLOW Hashavshevet " + HostRuntime.Version + ": read-only discovery and queries (watch)");
            EventLogSink.Write(EventLogEntryType.Information, EventLogSink.Started, "GOLD FLOW Hashavshevet " + HostRuntime.Version + " started.");
            red = StartCheck(erp, me);
            foreach (var line in red)
            {
                log.Error("CHECK_RED", line);
                EventLogSink.Write(EventLogEntryType.Error, EventLogSink.RedCheck, "GOLD FLOW Hashavshevet start check: " + line);
            }
            WriteCore(ErpProbe.Read(source));
            site = SiteOf(ErpConfig.Read(erp.DataDir));
            if (site == null) log.Warn("SITE_UNKNOWN", "erp.json names no https site: the queries part waits (run the setup again with the Hashavshevet role)");
            runner = new SqlRunner(ConnectionString);
            sql = new ErpSqlBridge(runner, line => { var c = core; if (c != null) c.SendLine(line); }, log, OpenAccount);
            job = new JobObject();
            core = NewCore();
            core.Start();
            probeTimer = new System.Threading.Timer(_ => Reprobe(), null, ProbeEvery, ProbeEvery);
            var handler = new ErpPipeHandler(State, LogTail, verb =>
            {
                refused++;
                log.Warn("PIPE_REFUSED", "unknown verb: " + verb);
            }, SetSiteToken);
            pipe = new StatusPipe(erp.PipeName, me, handler.Handle, m => log.Warn("PIPE", m), RootDaclMainService);
            pipe.Start();
        }

        /// <summary>the main service may ask this pipe (LocalService: the account of the packaged GoldFlowServer service)</summary>
        static readonly SecurityIdentifier[] RootDaclMainService = { Setup.RootDacl.LocalService };

        public static List<string> StartCheck(HostOptions erp, SecurityIdentifier me)
        {
            var lines = new List<string>();
            foreach (var f in AclCheck.CheckTree(erp.DataDir, new[] { AclCheck.LocalSystem, AclCheck.Administrators, me })) lines.Add("ACL " + f);
            if (Directory.Exists(erp.ConfigDir))
                foreach (var file in Directory.GetFiles(erp.ConfigDir, "*.json"))
                {
                    try
                    {
                        if (ConfigFile.HasBom(File.ReadAllBytes(file))) lines.Add("BOM " + file + ": config must be UTF-8 without a BOM");
                    }
                    catch (Exception e) { lines.Add("CONFIG " + file + ": cannot read it (" + e.Message + ")"); }
                }
            if (ErpConfig.Read(erp.DataDir) == null) lines.Add("CONFIG " + ErpConfig.File(erp.DataDir) + ": missing; run the setup with the Hashavshevet role");
            return lines;
        }

        void WriteCore(ErpFacts facts)
        {
            factsJson = facts.ToJson();
            foreach (var e in facts.Errors) log.Warn("PROBE", e);
            log.Info("PROBE", "installed: " + (facts.Installed ? "yes" : "no") + ", SQL instances: " + string.Join(", ", facts.SqlInstances.Select(i => i.Name + "=" + (i.State ?? "no service"))));
            ConfigFile.Write(Path.Combine(erp.ConfigDir, "core.json"), ErpConfig.CoreJson(facts, ErpConfig.Read(erp.DataDir)));
        }

        void Reprobe()
        {
            try
            {
                var facts = ErpProbe.Read(source);
                if (facts.ToJson() == factsJson) return;
                log.Info("PROBE_CHANGED", "the Windows facts changed: the module starts again with them");
                WriteCore(facts);
                var old = core;
                core = NewCore();
                if (old != null) old.Stop(10000);
                core.Start();
            }
            catch (Exception e)
            {
                log.Error("PROBE", e.Message);
            }
        }

        NodeCore NewCore()
        {
            var c = new NodeCore(erp, job, log);
            c.SqlRequested = line => { var b = sql; if (b != null) b.Enqueue(line); };
            var t = siteToken;
            if (t != null && site != null) c.SetToken(TokenLine(t, site));
            return c;
        }

        /// <summary>the site the setup wrote in erp.json: only https, else null (no token is used then)</summary>
        public static string SiteOf(Dictionary<string, object> cfg)
        {
            var s = Server.Json.Str(cfg, "site");
            if (string.IsNullOrEmpty(s)) return null;
            Uri u;
            if (!Uri.TryCreate(s, UriKind.Absolute, out u) || u.Scheme != Uri.UriSchemeHttps) return null;
            return s.TrimEnd('/');
        }

        public static string TokenLine(string token, string site)
        {
            return "{\"t\":\"token\",\"token\":" + Json.Quote(token) + ",\"site\":" + Json.Quote(site) + "}";
        }

        /// <summary>the main service's token, from the pipe: kept in memory, handed to the core; never logged</summary>
        void SetSiteToken(string token)
        {
            if (site == null) return;
            var first = siteToken == null;
            siteToken = token;
            var c = core;
            if (c != null) c.SetToken(TokenLine(token, site));
            if (first) log.Info("SITE_TOKEN", "the main service handed the site token: the queries part can call the site");
        }

        /// <summary>the old script's identity and database (ErpSqlConnection), read at each new connection</summary>
        string ConnectionString()
        {
            var cfg = ErpConfig.Read(erp.DataDir);
            var file = ErpSqlConnection.QueryConfigFile();
            string text = null;
            try { if (File.Exists(file)) text = File.ReadAllText(file); }
            catch (Exception e) { log.Warn("SQL_CONFIG", "cannot read " + file + " (" + e.GetType().Name + "): this account's Windows login is used"); }
            string who;
            var cs = ErpSqlConnection.Build(Server.Json.Str(cfg, "sqlServer"), Server.Json.Str(cfg, "sqlDatabase"), text, ErpSqlConnection.UnprotectMachine, out who);
            runner.SetWho(who);
            return cs;
        }

        /// <summary>a new customer account (ErpAccounts.cs): its own read-write connection as this service's Windows account, one transaction</summary>
        string OpenAccount(AccountCard card)
        {
            var cfg = ErpConfig.Read(erp.DataDir);
            var cs = SqlAccountDb.ConnectionString(Server.Json.Str(cfg, "sqlServer"), Server.Json.Str(cfg, "sqlDatabase"));
            return AccountWriter.Open(card, () => new SqlAccountDb(cs));
        }

        public string State()
        {
            var pid = core != null ? core.Pid : null;
            return "{\"t\":\"state\",\"host\":{\"service\":\"erp\",\"version\":" + Json.Quote(HostRuntime.Version) +
                ",\"pid\":" + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) +
                ",\"startedAt\":" + Json.Quote(startedAt.ToString("o", CultureInfo.InvariantCulture)) +
                ",\"corePid\":" + (pid.HasValue ? pid.Value.ToString(CultureInfo.InvariantCulture) : "null") +
                ",\"coreRestarts\":" + (core != null ? core.Restarts : 0).ToString(CultureInfo.InvariantCulture) +
                ",\"coreLastExit\":" + Json.Quote(core != null ? core.LastExit : null) +
                ",\"refused\":" + refused.ToString(CultureInfo.InvariantCulture) +
                ",\"siteToken\":" + (siteToken != null ? "true" : "false") +
                ",\"sql\":" + (sql == null ? "null" : "{\"ran\":" + sql.Ran.ToString(CultureInfo.InvariantCulture) + ",\"refused\":" + sql.Refused.ToString(CultureInfo.InvariantCulture) +
                    ",\"failed\":" + sql.Failed.ToString(CultureInfo.InvariantCulture) + ",\"accounts\":" + sql.Accounts.ToString(CultureInfo.InvariantCulture) + ",\"who\":" + Json.Quote(runner != null ? runner.Who : null) + "}") +
                ",\"green\":" + (red.Count == 0 ? "true" : "false") +
                ",\"red\":" + Json.Array(red.Take(50)) +
                "},\"core\":" + (core != null && core.LatestState != null ? core.LatestState : "null") + "}";
        }

        /// <summary>the end of today's ERP core log (written already redacted by the core, app/src/redact.mjs)</summary>
        string LogTail()
        {
            try
            {
                var f = new DirectoryInfo(erp.LogDir).GetFiles("core-*.log").OrderByDescending(x => x.LastWriteTimeUtc).FirstOrDefault();
                if (f == null) return "";
                string text;
                using (var st = new FileStream(f.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var r = new StreamReader(st, ConfigFile.Utf8NoBom)) text = r.ReadToEnd();
                return text.Length > 3000 ? text.Substring(text.Length - 3000) : text;
            }
            catch (Exception e) { return e.GetType().Name; }
        }

        public void Stop()
        {
            if (probeTimer != null) probeTimer.Dispose();
            probeTimer = null;
            if (pipe != null) pipe.Dispose();
            if (core != null) core.Stop(10000);
            if (sql != null) sql.Dispose();
            sql = null;
            if (job != null) job.Dispose();
            if (log != null) log.Info("ERP_STOP", "stopped");
            EventLogSink.Write(EventLogEntryType.Information, EventLogSink.Stopped, "GOLD FLOW Hashavshevet stopped.");
            pipe = null;
            core = null;
            job = null;
        }

        public void Dispose() { Stop(); }

        /// <summary>
        /// The ERP state as the main service sees it: the module's state, or "not-running" when the service does not answer. Used for
        /// the hello to the site (the module states) and the status window.
        /// </summary>
        public static string ModuleState(string erpPipeState)
        {
            if (erpPipeState == null) return "not-running";
            try
            {
                var core = Json.Obj(Json.ParseObject(erpPipeState), "core");
                var mod = Json.Obj(Json.Obj(core, "modules"), "erp-hashavshevet");
                return Json.Str(mod, "state") ?? "starting";
            }
            catch (FormatException) { return "not-running"; }
        }
    }

    /// <summary>The ERP pipe's whole vocabulary: it only reads. Anything else is refused and logged.</summary>
    public sealed class ErpPipeHandler
    {
        public static readonly string[] Verbs = { "ping", "state", "log-tail", "site-token" };
        /// <summary>the site's server token (rules/gold-server.ts signToken: gfs_ + base64url payload . base64url signature)</summary>
        public static readonly System.Text.RegularExpressions.Regex TokenRe = new System.Text.RegularExpressions.Regex(@"^gfs_[A-Za-z0-9_-]{10,1500}\.[A-Za-z0-9_-]{10,200}$");

        readonly Func<string> state;
        readonly Func<string> tail;
        readonly Action<string> refused;
        readonly Action<string> token;

        public ErpPipeHandler(Func<string> state, Func<string> tail, Action<string> refused, Action<string> token = null)
        {
            this.state = state;
            this.tail = tail;
            this.refused = refused ?? (_ => { });
            this.token = token ?? (_ => { });
        }

        public string Handle(string request)
        {
            var verb = (request ?? "").Trim();
            if (verb == "ping") return "{\"pong\":true}";
            // the token is kept and handed to the core, nothing runs; a malformed one is refused without a word of it in the log
            if (verb.StartsWith("site-token", StringComparison.Ordinal))
            {
                var t = verb.Substring("site-token".Length).Trim();
                if (!TokenRe.IsMatch(t)) { refused("site-token (malformed)"); return "{\"error\":\"site-token: not a token\"}"; }
                token(t);
                return "{\"ok\":true}";
            }
            if (verb == "state") return state();
            if (verb == "log-tail") return "{\"t\":\"log-tail\",\"tail\":" + Json.Quote(tail()) + "}";
            var shown = verb.Length > 40 ? verb.Substring(0, 40) + "…" : verb;
            refused(shown);
            return "{\"error\":" + Json.Quote("unknown verb: " + shown) + ",\"verbs\":" + Json.Array(Verbs) + "}";
        }
    }

    /// <summary>What the Service Control Manager runs for GoldFlowErp.</summary>
    public sealed class ErpService : ServiceBase
    {
        readonly HostOptions o;
        ErpRuntime runtime;

        public ErpService(HostOptions o)
        {
            this.o = o;
            ServiceName = ErpConfig.ServiceName;
            CanStop = true;
            CanShutdown = true;
            AutoLog = false;
        }

        protected override void OnStart(string[] args)
        {
            runtime = new ErpRuntime(o);
            runtime.Start();
        }

        protected override void OnStop()
        {
            RequestAdditionalTime(20000);
            if (runtime != null) runtime.Stop();
            runtime = null;
        }

        protected override void OnShutdown() { OnStop(); }
    }
}
