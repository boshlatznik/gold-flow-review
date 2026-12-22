using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.ServiceProcess;
using System.Text;

namespace GoldFlow.Server.Setup
{
    public enum Level { Green, Yellow, Red }

    /// <summary>One line of the self-test: a level, a sentence (he/en, through T.S) and, when not green, how to fix it.</summary>
    public sealed class CheckLine
    {
        public string Id;
        public Level Level;
        public string Text;
        public string Fix;
        /// <summary>red on these keeps the wizard on its last page with "נסה שוב" (spec §6: lines 1–6)</summary>
        public bool Blocking;
    }

    /// <summary>What the self-test reads from the computer: real on Windows, fakes in the portable tests.</summary>
    public sealed class SelfTestEnv
    {
        /// <summary>null = the service is not installed; else its status ("Running", "Stopped", …)</summary>
        public Func<string> ServiceStatus;
        /// <summary>the service's state line over the status pipe, or an exception</summary>
        public Func<string> PipeState;
        /// <summary>a token from the site with the device key: its lifetime in seconds; the client's Date header in LastDate</summary>
        public Func<Dictionary<string, object>, SiteClient, int> Token;
        public Func<int> Printers;
        public Func<string, long> FreeBytes;
        public Func<string, string> ProbeWrite;
        /// <summary>the DACL read-back of every file and folder under a root (AclCheck.CheckTree)</summary>
        public Func<string, List<AclFinding>> Acl;
        public Func<DateTimeOffset> Now = () => DateTimeOffset.UtcNow;
        /// <summary>which release of the Node core runs, and whether it verifies (Update/UpdateStore.cs)</summary>
        public Func<Update.ActiveApp> ActiveRelease = () => new Update.ActiveApp();
        /// <summary>how long to wait for the service to answer with the new config after a restart</summary>
        public int PipeWaitMs = 30000;
        /// <summary>the GoldFlowErp service's status (null = not installed), its state over \\.\pipe\GoldFlowErp, its command line, its config</summary>
        public Func<string> ErpServiceStatus = () => null;
        public Func<string> ErpPipeState = () => { throw new InvalidOperationException("no ERP pipe"); };
        public Func<string> ErpImagePath = () => null;
        public Func<Dictionary<string, object>> ErpConfig = () => null;
        /// <summary>BitLocker on a drive ("on", "encrypting", "off", "unknown"; AtRest.cs)</summary>
        public Func<string, string> BitLocker = d => "unknown";
        /// <summary>the time source as it is now (TimeSource.State): "running", or "failed" and why</summary>
        public Func<KeyValuePair<string, string>> TimeState = () => new KeyValuePair<string, string>("failed", "not-checked");
        /// <summary>the CI runner's state from its heartbeat (CiRunner.State)</summary>
        public Func<string> CiState = () => CiRunner.State(CiRunner.ReadLogTail(CiRunner.DefaultRoot), DateTimeOffset.UtcNow);
        /// <summary>the site's clock in milliseconds, a few samples (SiteClient.TimeSamples); null = only the Date header</summary>
        public Func<SiteClient, List<ClockCheck.Sample>> ClockSamples;
        /// <summary>the command line the ERP service should have (this exe)</summary>
        public string ErpWantedPath;

        public static SelfTestEnv Windows(HostOptions o)
        {
            return new SelfTestEnv
            {
                ServiceStatus = () =>
                {
                    try { using (var sc = new ServiceController(SetupRun.ServiceName)) return sc.Status.ToString(); }
                    catch (InvalidOperationException) { return null; }
                },
                PipeState = () => StatusPipe.Query(o.PipeName, "state"),
                Acl = root => AclCheck.CheckTree(root, RootDacl.Required(RootDacl.LocalService)),
                ActiveRelease = () => new Update.UpdateStore(o.DataDir, Update.Release.CompiledKeys(), HostRuntime.Version).Resolve(o.AppDir),
                Token = (server, client) =>
                {
                    using (var key = DeviceKey.Open())
                    {
                        if (key == null) throw new SiteException("site.noKey", "the device key is missing");
                        return client.Token(Json.Str(server, "serverId"), m => DeviceKey.Sign(key, m));
                    }
                },
                Printers = () => System.Drawing.Printing.PrinterSettings.InstalledPrinters.Count,
                FreeBytes = dir => new DriveInfo(Path.GetPathRoot(dir)).AvailableFreeSpace,
                ErpServiceStatus = () =>
                {
                    try { using (var sc = new ServiceController(Erp.ErpConfig.ServiceName)) return sc.Status.ToString(); }
                    catch (InvalidOperationException) { return null; }
                },
                ErpPipeState = () => StatusPipe.Query(o.ErpPipe, "state", 3000),
                ErpImagePath = () => { var c = Erp.ErpServiceControl.Config(Erp.ErpConfig.ServiceName); return c.HasValue ? c.Value.Value : null; },
                ErpConfig = () => Erp.ErpConfig.Read(o.ErpDir),
                ErpWantedPath = Erp.ErpSetup.BinaryPath(o),
                BitLocker = AtRest.BitLocker,
                TimeState = () => TimeSource.State(new WindowsTimeMachine(), new WindowsFirewall()),
                ClockSamples = client => client.TimeSamples(3),
                ProbeWrite = dir =>
                {
                    var f = Path.Combine(dir, ".selftest-" + Guid.NewGuid().ToString("N").Substring(0, 8));
                    File.WriteAllBytes(f, new byte[] { 1 });
                    File.Delete(f);
                    return null;
                },
            };
        }
    }

    /// <summary>
    /// The self-test (docs/specs/gold-flow-server.md §6): the setup's last page, `GoldFlowServer.exe selftest`, and the status window's
    /// "בדיקה עצמית". Each line is green, yellow or red with a sentence in the setup's language and a fix. Red on a blocking line keeps
    /// the setup open; `selftest` exits 1 on any red.
    /// </summary>
    public static class SelfTest
    {
        public static List<CheckLine> Run(HostOptions o, SelfTestEnv env)
        {
            var lines = new List<CheckLine>();
            Action<string, Level, bool, string, string> add = (id, lvl, blocking, text, fix) =>
                lines.Add(new CheckLine { Id = id, Level = lvl, Blocking = blocking, Text = text, Fix = fix });

            // 1. the setup was saved
            var setup = SetupRun.Saved(o);
            var server = SetupRun.SavedServer(o);
            if (setup == null || server == null) add("setup", Level.Red, true, T.S("st.setup.missing"), T.S("fix.runSetup"));
            else add("setup", Level.Green, true, T.S("st.setup.ok", string.Join(", ", Json.Strings(setup, "roles").Select(RoleName))), null);
            var roles = Json.Strings(setup, "roles");
            object ts;
            var timeSource = setup != null && setup.TryGetValue("timeSource", out ts) && ts is bool && (bool)ts;

            // 2. the service
            var status = env.ServiceStatus();
            var site = server != null ? Json.Str(server, "site") : null;
            if (status == null) add("service", Level.Red, true, T.S("st.service.missing"), T.S("fix.reinstall", SetupRun.SiteLink(site, SetupRun.DownloadsPath)));
            else if (status != "Running") add("service", Level.Red, true, T.S("st.service.notRunning", status), T.S("fix.startService"));
            else add("service", Level.Green, true, T.S("st.service.ok"), null);

            // 3. the service answers, and runs with the config the setup wrote (not a virtualized copy)
            string state = null;
            string pipeError = null;
            var waited = 0;
            while (true)
            {
                try
                {
                    state = env.PipeState();
                    pipeError = null;
                    if (setup == null || SameRoles(state, roles)) break;
                }
                catch (Exception e) { pipeError = e.Message; }
                if (waited >= env.PipeWaitMs) break;
                System.Threading.Thread.Sleep(500);
                waited += 500;
            }
            if (state == null) add("pipe", Level.Red, true, T.S("st.pipe.none", pipeError ?? ""), T.S("fix.startService"));
            else if (setup != null && !SameRoles(state, roles)) add("pipe", Level.Red, true, T.S("st.pipe.otherConfig"), T.S("fix.restartService"));
            else add("pipe", Level.Green, true, T.S("st.pipe.ok"), null);

            // 4. DACLs, read back from every file and folder under the two roots
            var findings = env.Acl(o.DataDir);
            var dataDir = setup != null ? Json.Str(setup, "dataDir") : null;
            if (dataDir != null) findings.AddRange(env.Acl(dataDir));
            if (findings.Count > 0) add("acl", Level.Red, true, T.S("st.acl.bad", findings.Count, findings[0].ToString()), T.S("fix.runSetup"));
            else add("acl", Level.Green, true, T.S("st.acl.ok"), null);

            // 5. config: UTF-8 without a BOM, valid JSON
            var bad = new List<string>();
            if (Directory.Exists(o.ConfigDir))
                foreach (var f in Directory.GetFiles(o.ConfigDir, "*.json"))
                {
                    try
                    {
                        var bytes = File.ReadAllBytes(f);
                        if (ConfigFile.HasBom(bytes)) bad.Add(Path.GetFileName(f) + " (BOM)");
                        else Json.Parse(ConfigFile.Utf8NoBom.GetString(bytes));
                    }
                    catch (Exception) { bad.Add(Path.GetFileName(f)); }
                }
            if (bad.Count > 0) add("config", Level.Red, true, T.S("st.config.bad", string.Join(", ", bad)), T.S("fix.runSetup"));
            else add("config", Level.Green, true, T.S("st.config.ok"), null);

            // 6. the site: a token with the device key, and the clock
            if (server != null)
            {
                try
                {
                    var client = new SiteClient(Json.Str(server, "site"));
                    env.Token(server, client);
                    var name = Json.Str(server, "supplierName") ?? Json.Str(server, "plantName") ?? "";
                    add("site", Level.Green, true, T.S("st.site.ok", name, client.Site.Host), null);
                    ClockLine(env, client, timeSource, add);
                }
                catch (SiteException e)
                {
                    var servers = SetupRun.SiteLink(Json.Str(server, "site"), SetupRun.ServersPath);
                    add("site", Level.Red, true, T.S("st.site.bad", T.S(e.Key, servers), e.Message), T.S(e.Key == "site.revoked" ? "fix.repair" : "fix.network", servers));
                }
            }

            // 7. the data folder (only when a ticked role keeps data)
            if (dataDir != null)
            {
                object capV;
                var cap = setup.TryGetValue("dataCapGb", out capV) && capV is double ? (int)(double)capV : Catalog.DataCapGb;
                try
                {
                    env.ProbeWrite(dataDir);
                    var free = env.FreeBytes(dataDir) / MachineFacts.Gb;
                    if (free < 10) add("data", Level.Yellow, false, T.S("st.data.low", dataDir, free, cap), T.S("fix.disk"));
                    else add("data", Level.Green, false, T.S("st.data.ok", dataDir, free, cap), null);
                }
                catch (Exception e)
                {
                    add("data", Level.Red, false, T.S("st.data.bad", dataDir, e.Message), T.S("fix.runSetup"));
                }
            }

            // 8B: the local copies on an encrypted drive (BitLocker). Yellow, never red: the copies are of the cloud's own data
            if (dataDir != null)
            {
                var drive = AtRest.DriveOf(dataDir);
                var bl = drive != null ? env.BitLocker(drive) : "unknown";
                if (bl == "on") add("at-rest", Level.Green, false, T.S("st.atRest.on", drive), null);
                else if (bl == "encrypting") add("at-rest", Level.Yellow, false, T.S("st.atRest.encrypting", drive), null);
                else if (bl == "off") add("at-rest", Level.Yellow, false, T.S("st.atRest.off", drive), T.S("fix.bitlocker", drive));
                else add("at-rest", Level.Yellow, false, T.S("st.atRest.unknown", drive ?? dataDir), T.S("fix.bitlockerCheck"));
            }

            // the release of the Node core: a signed one that verifies, or the package's own; never a file that fails the check
            var rel = env.ActiveRelease();
            if (rel.Refused != null) add("release", Level.Red, false, T.S("st.release.refused", rel.Refused), T.S("fix.release"));
            else if (rel.Version != null) add("release", Level.Green, false, T.S("st.release.ok", rel.Version, rel.State == "trial" ? T.S("st.release.trial") : ""), null);
            else add("release", Level.Green, false, T.S("st.release.package", HostRuntime.Version), null);

            // 8. the modules the ticked roles asked for that this version does not have yet
            if (setup != null)
            {
                var kind = Json.Str(setup, "kind");
                var later = RolePlan.Modules(roles, kind).Where(m => !CompiledModules.Contains(m) && !HostModules.Contains(m)).ToList();
                if (later.Count > 0) add("modules", Level.Yellow, false, T.S("st.modules.later", string.Join(", ", later)), null);
                else add("modules", Level.Green, false, T.S("st.modules.ok"), null);
            }

            // the time source (the owner 13.12): the plant's computers take their time from here
            if (timeSource)
            {
                var t = env.TimeState();
                if (t.Key == "running") add("time", Level.Green, false, T.S("st.time.ok"), null);
                else add("time", Level.Red, false, T.S("st.time.bad", TimeWhy(t.Value)), T.S("fix.timeSource"));
            }

            // the CI runner (role ci, the owner 14.12): its heartbeat. Yellow, never red: the plant's work never depends on it, and GitHub's own
            // runners take the checks when it is down (the site turns CI_RUNS_ON back)
            if (roles.Contains(CiRunner.Role))
            {
                var ci = env.CiState();
                if (ci == "running") add("ci", Level.Green, false, T.S("st.ci.ok", CiRunner.Runners), null);
                else add("ci", Level.Yellow, false, T.S("st.ci.bad", ci), T.S("fix.ciRunner", CiRunner.LogFile(CiRunner.DefaultRoot)));
            }

            // the attendance role (stage 23): Adkanit's folders as the service itself sees them (the module's own check)
            if (roles.Contains("attendance")) AdkanitLines(setup, state, add);

            // the local backup copy (stage 24, plan item 9): the token, the module's state, and the newest verified copy's age
            if (setup != null && RolePlan.Modules(roles, Json.Str(setup, "kind")).Contains(BackupToken.Module)) BackupLines(o, env, setup, state, add);

            // the Hashavshevet role: its own service, under its own account, answering on its pipe with the discovery's state
            if (roles.Contains("erp")) ErpLines(env, add);

            // 9. printers (printing roles only: without one, nothing looks for printers)
            if (RolePlan.Printing(roles))
            {
                var n = env.Printers();
                if (n < 1) add("printers", Level.Red, false, T.S("st.printers.none"), T.S("fix.printer"));
                else add("printers", Level.Green, false, T.S("st.printers.ok", n), null);
            }
            return lines;
        }

        /// <summary>
        /// This computer's clock against the site's. With the time source ticked, more than 2 seconds off (after the measurement's own
        /// uncertainty) is red: every computer that takes its time from here would be off too. Without it, 2 minutes is yellow, as before.
        /// An older site with no /api/server/time: the Date header (whole seconds), never red on that alone.
        /// </summary>
        static void ClockLine(SelfTestEnv env, SiteClient client, bool timeSource, Action<string, Level, bool, string, string> add)
        {
            KeyValuePair<double, double>? off = null;
            if (env.ClockSamples != null)
            {
                try { off = ClockCheck.Offset(env.ClockSamples(client)); }
                catch (SiteException) { off = null; }
            }
            if (off.HasValue)
            {
                var sec = off.Value.Key;
                var shown = Math.Abs(sec).ToString("0.0", System.Globalization.CultureInfo.InvariantCulture);
                if (timeSource && ClockCheck.Off(sec, off.Value.Value, ClockCheck.TimeSourceMaxSeconds)) add("clock", Level.Red, false, T.S("st.clock.offSource", shown), T.S("fix.clockSource"));
                else if (ClockCheck.Off(sec, off.Value.Value, ClockCheck.OtherMaxSeconds)) add("clock", Level.Yellow, false, T.S("st.clock.off", (int)Math.Abs(sec)), T.S("fix.clock"));
                else add("clock", Level.Green, false, T.S("st.clock.okExact", shown), null);
                return;
            }
            if (!client.LastDate.HasValue) return;
            var skew = Math.Abs((env.Now() - client.LastDate.Value).TotalSeconds);
            if (skew > ClockCheck.OtherMaxSeconds) add("clock", Level.Yellow, false, T.S("st.clock.off", (int)skew), T.S("fix.clock"));
            else add("clock", Level.Green, false, T.S("st.clock.ok"), null);
        }

        static string TimeWhy(string why)
        {
            switch (why)
            {
                case "service": return T.S("st.time.service");
                case "ntp-server": return T.S("st.time.ntp-server");
                case "firewall": return T.S("st.time.firewall");
                default: return T.S("st.time.other");
            }
        }

        public static string ModeName(string mode)
        {
            return mode == "live" ? T.S("adkanit.mode.live") : mode == "parity" ? T.S("adkanit.mode.parity") : T.S("adkanit.mode.watch");
        }

        /// <summary>the adkanit module's own check of its folders (app/src/adkanit.mjs probe), read from the service's state</summary>
        static void AdkanitLines(Dictionary<string, object> setup, string state, Action<string, Level, bool, string, string> add)
        {
            var a = Json.Obj(setup, "adkanit");
            var mode = Json.Str(a, "mode") ?? "watch";
            var drop = Json.Str(a, "dropDir") ?? "";
            var compare = Json.Str(a, "compareDir") ?? "";
            Dictionary<string, object> folders = null;
            try { folders = Json.Obj(Json.Obj(Json.Obj(Json.Obj(Json.ParseObject(state ?? "{}"), "core"), "modules"), "adkanit"), "folders"); }
            catch (FormatException) { }
            if (folders == null) { add("adkanit", Level.Yellow, false, T.S("st.adkanit.pending"), null); return; }
            var d = Json.Str(folders, "drop") ?? "none";
            var why = Json.Str(folders, "why") ?? "";
            if (d == "ok") add("adkanit", Level.Green, false, T.S("st.adkanit.dropOk", drop, ModeName(mode)), null);
            else if (d == "none") add("adkanit", mode == "live" ? Level.Red : Level.Yellow, false, T.S("st.adkanit.noDrop"), T.S("fix.adkanitPage"));
            else if (d == "missing") add("adkanit", Level.Red, false, T.S("st.adkanit.dropMissing", drop), T.S(AdkanitFolders.IsUnc(drop) ? "fix.adkanitShare" : "fix.adkanitPage"));
            else add("adkanit", Level.Red, false, T.S("st.adkanit.dropNoWrite", drop, why), T.S(AdkanitFolders.IsUnc(drop) ? "fix.adkanitShare" : "fix.adkanitWrite"));
            var cmp = Json.Str(folders, "compare") ?? "none";
            if (cmp == "missing" || cmp == "no-read") add("adkanit-compare", mode == "parity" ? Level.Red : Level.Yellow, false, T.S("st.adkanit.compareBad", compare), T.S("fix.adkanitPage"));
        }

        /// <summary>
        /// The backup module (stage 24) as the service sees it: live (this computer is the plant's copy) with no token, a refused token, an
        /// error, or a newest copy older than 36 hours is red; in watch (beside the old script) the same is yellow. Never a path or the token.
        /// </summary>
        static void BackupLines(HostOptions o, SelfTestEnv env, Dictionary<string, object> setup, string state, Action<string, Level, bool, string, string> add)
        {
            object lv;
            var live = setup.TryGetValue("backupLive", out lv) && lv is bool && (bool)lv;
            var bad = live ? Level.Red : Level.Yellow;
            var mode = T.S(live ? "st.backup.live" : "st.backup.watch");
            Dictionary<string, object> m = null;
            try { m = Json.Obj(Json.Obj(Json.Obj(Json.ParseObject(state ?? "{}"), "core"), "modules"), BackupToken.Module); }
            catch (FormatException) { }
            var word = Json.Str(m, "state") ?? "";
            if (!BackupToken.Sealed(o)) { add("backup", bad, false, T.S("st.backup.noToken", mode), T.S("fix.backupToken", BackupToken.NewTokenUrl)); return; }
            if (word == "refused") { add("backup", bad, false, T.S("st.backup.refused", mode), T.S("fix.backupToken", BackupToken.NewTokenUrl)); return; }
            if (word == "error") { add("backup", bad, false, T.S("st.backup.error", mode, Json.Str(m, "why") ?? ""), T.S("fix.backupError")); return; }
            var day = Json.Str(m, "latestDay");
            var age = BackupToken.AgeHours(day, env.Now().ToLocalTime().DateTime);
            if (age == null) { add("backup", Level.Yellow, false, T.S("st.backup.none", mode), null); return; }
            var hours = (int)Math.Floor(age.Value);
            if (age.Value > BackupToken.StaleHours) add("backup", bad, false, T.S("st.backup.old", mode, day, hours), T.S("fix.backupOld"));
            else add("backup", Level.Green, false, T.S("st.backup.ok", mode, day, hours), null);
        }

        static void ErpLines(SelfTestEnv env, Action<string, Level, bool, string, string> add)
        {
            var status = env.ErpServiceStatus();
            if (status == null) { add("erp", Level.Red, false, T.S("st.erp.missing"), T.S("fix.runSetup")); return; }
            if (status != "Running") { add("erp", Level.Red, false, T.S("st.erp.notRunning", status), T.S("fix.erpAccount")); return; }
            string state = null;
            try { state = env.ErpPipeState(); }
            catch (Exception) { }
            var module = Erp.ErpRuntime.ModuleState(state);
            if (state == null) add("erp", Level.Red, false, T.S("st.erp.noPipe"), T.S("fix.erpRestart"));
            else if (module == "failed" || module == "not-running") add("erp", Level.Red, false, T.S("st.erp.module", module), T.S("fix.erpRestart"));
            else add("erp", Level.Green, false, T.S("st.erp.ok", ErpSummary(state)), null);
            var path = env.ErpImagePath();
            if (path != null && env.ErpWantedPath != null && !string.Equals(path, env.ErpWantedPath, StringComparison.OrdinalIgnoreCase))
                add("erp-path", Level.Yellow, false, T.S("st.erp.oldPath"), T.S("fix.openApp"));
            var cfg = env.ErpConfig();
            object admin;
            if (cfg != null && cfg.TryGetValue("accountIsAdmin", out admin) && admin is bool && (bool)admin)
                add("erp-account", Level.Yellow, false, T.S("st.erp.admin", Json.Str(cfg, "account") ?? ""), T.S("fix.erpAdmin"));
        }

        /// <summary>"installed, SQL: WIZSOFT=Running" from the module's state, in the setup's language</summary>
        static string ErpSummary(string state)
        {
            try
            {
                var mod = Json.Obj(Json.Obj(Json.Obj(Json.ParseObject(state), "core"), "modules"), "erp-hashavshevet");
                var d = Json.Obj(mod, "discovery");
                if (d == null) return T.S("st.erp.pending");
                object inst;
                var installed = d.TryGetValue("installed", out inst) && inst is bool && (bool)inst;
                var sql = Json.Strings(d, "sql");
                return (installed ? T.S("st.erp.installed") : T.S("st.erp.notInstalled")) + (sql.Count > 0 ? ", SQL: " + string.Join(", ", sql) : "");
            }
            catch (FormatException) { return T.S("st.erp.pending"); }
        }

        /// <summary>Modules the host itself runs (no Node process): printers discovery, Discovery/ (stage 8).</summary>
        public static readonly string[] HostModules = { "printers", TimeSource.Module, CiRunner.Module };

        /// <summary>The modules in this version's core (app/src/modules.mjs MODULES); a test keeps the two equal.</summary>
        public static readonly string[] CompiledModules = { "heartbeat", "whatsapp", "backup", "monitor", "cache", "files", "print", "offline", "adkanit", "kiosk", "lumen", "erp-hashavshevet" };

        static string RoleName(string id)
        {
            var r = Catalog.Role(id);
            return r != null ? Catalog.Pick(r.Name, T.Lang) : id;
        }

        /// <summary>the core's roles in the pipe state are the setup's (the service reads the same config file)</summary>
        public static bool SameRoles(string state, IList<string> roles)
        {
            try
            {
                var core = Json.Obj(Json.ParseObject(state), "core");
                var c = Json.Obj(core, "core");
                if (c == null) return false;
                var seen = Json.Strings(c, "roles");
                return seen.Count == roles.Count && roles.All(seen.Contains);
            }
            catch (Exception) { return false; }
        }

        public static bool AnyRed(IEnumerable<CheckLine> lines) { return lines.Any(l => l.Level == Level.Red); }
        /// <summary>the Hashavshevet service is red (not installed, not running, not answering): the wizard points back to its page</summary>
        public static bool ErpAccountRed(IEnumerable<CheckLine> lines) { return lines.Any(l => l.Id == "erp" && l.Level == Level.Red); }
        public static bool BlockingRed(IEnumerable<CheckLine> lines) { return lines.Any(l => l.Level == Level.Red && l.Blocking); }

        /// <summary>The lines for people: one per check, a mark, the sentence, and under it the fix.</summary>
        public static string Format(IEnumerable<CheckLine> lines)
        {
            var b = new StringBuilder();
            b.AppendLine(T.S("st.title"));
            foreach (var l in lines)
            {
                var mark = l.Level == Level.Green ? "✔" : l.Level == Level.Yellow ? "!" : "✖";
                var word = T.S(l.Level == Level.Green ? "st.green" : l.Level == Level.Yellow ? "st.yellow" : "st.red");
                b.Append(mark).Append(' ').Append(word).Append(": ").AppendLine(l.Text);
                if (!string.IsNullOrEmpty(l.Fix)) b.Append("    ").Append(T.S("st.fix")).Append(": ").AppendLine(l.Fix);
            }
            b.AppendLine(AnyRed(lines) ? T.S("st.summary.red") : T.S("st.summary.ok"));
            return b.ToString();
        }

        public static string ToJson(IEnumerable<CheckLine> lines)
        {
            var b = new StringBuilder("{\"lang\":" + Json.Quote(T.Lang) + ",\"red\":" + (AnyRed(lines) ? "true" : "false") + ",\"lines\":[");
            var first = true;
            foreach (var l in lines)
            {
                if (!first) b.Append(',');
                first = false;
                b.Append("{\"id\":").Append(Json.Quote(l.Id)).Append(",\"level\":").Append(Json.Quote(l.Level.ToString().ToLowerInvariant()))
                    .Append(",\"blocking\":").Append(l.Blocking ? "true" : "false").Append(",\"text\":").Append(Json.Quote(l.Text))
                    .Append(",\"fix\":").Append(Json.Quote(l.Fix)).Append('}');
            }
            return b.Append("]}").ToString();
        }
    }
}
