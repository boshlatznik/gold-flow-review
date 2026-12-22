using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Principal;
using GoldFlow.Server.Discovery;
using GoldFlow.Server.Update;

namespace GoldFlow.Server
{
    /// <summary>
    /// What the service does between start and stop, the same in `service` and `console` mode:
    ///   1. the start check: the DACL of every file under the data folder (SYSTEM, Administrators and the service SID) and under the
    ///      program folder (SYSTEM, Administrators), and no config file with a BOM. Every red line goes to the Event Log and the state.
    ///   2. its own config written without a BOM (config\host.json; config\core.json only when there is none yet);
    ///   3. the Node core in a Job Object; 4. the status pipe.
    /// </summary>
    public sealed class HostRuntime : IDisposable
    {
        /// <summary>Until the wizard (stage 3) writes the roles and modules: no role, only the skeleton's heartbeat. The core starts only what is listed.</summary>
        public const string DefaultCoreConfig = "{\n  \"roles\": [],\n  \"modules\": [\"heartbeat\"],\n  \"settings\": {}\n}\n";

        readonly HostOptions o;
        readonly SecurityIdentifier serviceSid;
        HostLog log;
        JobObject job;
        NodeCore core;
        StatusPipe pipe;
        DateTimeOffset startedAt;
        List<string> red = new List<string>();
        int refused;

        public HostRuntime(HostOptions o, SecurityIdentifier serviceSid = null)
        {
            this.o = o;
            this.serviceSid = serviceSid ?? WindowsIdentity.GetCurrent().User;
        }

        public static string Version
        {
            get { return Assembly.GetExecutingAssembly().GetName().Version.ToString(3); }
        }

        public IList<string> Red { get { return red; } }

        public void Start()
        {
            startedAt = DateTimeOffset.Now;
            Directory.CreateDirectory(o.ConfigDir);
            Directory.CreateDirectory(o.LogDir);
            log = new HostLog(o.LogDir);
            log.Info("HOST_START", "GOLD FLOW Server " + Version + ", service SID " + serviceSid.Value);
            EventLogSink.Write(EventLogEntryType.Information, EventLogSink.Started, "GOLD FLOW Server " + Version + " started.");

            red = StartCheck(o, serviceSid);
            foreach (var line in red)
            {
                log.Error("CHECK_RED", line);
                EventLogSink.Write(EventLogEntryType.Error, EventLogSink.RedCheck, "GOLD FLOW Server start check: " + line);
            }

            ConfigFile.Write(Path.Combine(o.ConfigDir, "host.json"),
                "{\n  \"version\": " + Json.Quote(Version) + ",\n  \"startedAt\": " + Json.Quote(startedAt.ToString("o", CultureInfo.InvariantCulture)) +
                ",\n  \"pipe\": " + Json.Quote(o.PipeName) + "\n}\n");
            var coreConfig = Path.Combine(o.ConfigDir, "core.json");
            if (!File.Exists(coreConfig)) ConfigFile.Write(coreConfig, DefaultCoreConfig);
            else if (o.CoreService != "erp") SyncRoleModules(coreConfig);

            job = new JobObject();
            packagedAppDir = o.AppDir;
            updates = new UpdateStore(o.DataDir, Release.CompiledKeys(), Version);
            StartCore();
            gate = new System.Threading.Timer(_ => GateTick(), null, 10000, 10000);
            StartSiteLink();
            StartErpWatch();
            // the time source's state and Adkanit's share (stage 23): both only read the config; without the tick / a share, nothing runs
            localNeeds = new System.Threading.Timer(_ => LocalNeedsTick(), null, 3000, 60000);

            var handler = new StatusHandler(State, verb =>
            {
                refused++;
                log.Warn("PIPE_REFUSED", "unknown verb: " + verb);
                EventLogSink.Write(EventLogEntryType.Warning, EventLogSink.PipeRefused, "GOLD FLOW Server status pipe refused a request: " + verb);
            }, () => core != null ? core.QrJson() : "{\"t\":\"qr\",\"modules\":{}}");
            pipe = new StatusPipe(o.PipeName, serviceSid, handler.Handle, m => log.Warn("PIPE", m));
            pipe.Start();
        }

        /// <summary>The red lines of the start check (empty = green).</summary>
        public static List<string> StartCheck(HostOptions o, SecurityIdentifier serviceSid)
        {
            var lines = new List<string>();
            var dataRequired = new[] { AclCheck.LocalSystem, AclCheck.Administrators, serviceSid };
            foreach (var f in AclCheck.CheckTree(o.DataDir, dataRequired)) lines.Add("ACL " + f);
            // the MSIX package folder is Windows' own (read-only, its DACL set by Windows): only our own layout is checked
            if (!o.Packaged)
                foreach (var f in AclCheck.CheckTree(o.ProgramDir, new[] { AclCheck.LocalSystem, AclCheck.Administrators })) lines.Add("ACL " + f);
            if (Directory.Exists(o.ConfigDir))
                foreach (var file in Directory.GetFiles(o.ConfigDir, "*.json"))
                {
                    try
                    {
                        if (ConfigFile.HasBom(File.ReadAllBytes(file))) lines.Add("BOM " + file + ": config must be UTF-8 without a BOM");
                    }
                    catch (Exception e)
                    {
                        lines.Add("CONFIG " + file + ": cannot read it (" + e.Message + ")");
                    }
                }
            return lines;
        }

        /// <summary>The state the pipe serves: the host's own, and the core's last state line as it came.</summary>
        public string State()
        {
            var pid = core != null ? core.Pid : null;
            return "{\"t\":\"state\",\"host\":{\"version\":" + Json.Quote(Version) +
                ",\"pid\":" + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) +
                ",\"startedAt\":" + Json.Quote(startedAt.ToString("o", CultureInfo.InvariantCulture)) +
                ",\"corePid\":" + (pid.HasValue ? pid.Value.ToString(CultureInfo.InvariantCulture) : "null") +
                ",\"coreRestarts\":" + (core != null ? core.Restarts : 0).ToString(CultureInfo.InvariantCulture) +
                ",\"coreLastExit\":" + Json.Quote(core != null ? core.LastExit : null) +
                ",\"refused\":" + refused.ToString(CultureInfo.InvariantCulture) +
                ",\"green\":" + (red.Count == 0 ? "true" : "false") +
                ",\"red\":" + Json.Array(red.Take(50)) +
                ",\"release\":{\"version\":" + Json.Quote(active != null ? active.Version : null) + ",\"state\":" + Json.Quote(active != null ? active.State : null) +
                ",\"refused\":" + Json.Quote(active != null ? active.Refused : null) + ",\"last\":" + Json.Quote(lastUpdate) + "}" +
                ",\"site\":" + (link == null ? "null" : "{\"plant\":" + Json.Quote(link.PlantName) + ",\"lastHello\":" + Json.Quote(link.LastHello.HasValue ? link.LastHello.Value.ToString("o", CultureInfo.InvariantCulture) : null) +
                    ",\"error\":" + Json.Quote(link.LastError) + ",\"revoked\":" + (link.Revoked ? "true" : "false") + ",\"latest\":" + Json.Quote(link.LatestVersion) + "}") +
                "},\"core\":" + (core != null && core.LatestState != null ? core.LatestState : "null") +
                ",\"erp\":" + (erpWatched ? (erpState ?? "{\"t\":\"state\",\"answer\":false}") : "null") + "}";
        }

        // ── the Hashavshevet service (Erp/ErpRuntime.cs): its state over its pipe, for the status window and the hello. Only "state" ──
        System.Threading.Timer erpTimer;
        volatile string erpState;
        volatile bool erpWatched;

        void StartErpWatch()
        {
            try { erpWatched = Json.Strings(Json.ParseObject(ConfigFile.Read(Path.Combine(o.ConfigDir, "core.json"))), "roles").Contains("erp"); }
            catch (Exception) { erpWatched = false; }
            if (!erpWatched) return;
            erpTimer = new System.Threading.Timer(_ =>
            {
                try { erpState = StatusPipe.Query(o.ErpPipe, "state", 1000); }
                catch (Exception) { erpState = null; }
                // the Hashavshevet service started again (or later than this one) and has no token yet: it gets the current one now
                if (erpState != null && erpState.Contains("\"siteToken\":false") && erpToken != null) GiveErpToken(erpToken);
            }, null, 3000, 15000);
        }

        volatile string erpToken;

        /// <summary>
        /// The Hashavshevet service cannot sign with the device key (its account has no right on it, §2), so this service hands it the
        /// token over its pipe (stage 14, the queries part). It uses it only against the site in its own erp.json. Never logged.
        /// </summary>
        void GiveErpToken(string token)
        {
            if (!erpWatched) return;
            erpToken = token;
            try { StatusPipe.Query(o.ErpPipe, "site-token " + token, 2000); }
            catch (Exception) { }
        }

        // ── releases of the Node core (docs/specs/gold-flow-server.md §7, Update/UpdateStore.cs) ──
        string packagedAppDir;
        Printing.DriverPrintService driverPrint;
        UpdateStore updates;
        ActiveApp active;
        System.Threading.Timer gate;
        readonly object updateGate = new object();
        volatile bool updating;
        string lastUpdate;
        readonly HashSet<string> refusedUrls = new HashSet<string>();

        /// <summary>
        /// A module this version adds to a role reaches a computer set up before (16.12: MAIN SERVER had "attendance" but no lumen, since
        /// core.json is written only by the setup and a role change). Additions only; the main service alone writes it, before the core starts.
        /// </summary>
        void SyncRoleModules(string path)
        {
            try
            {
                List<string> added;
                var next = Setup.RolePlan.WithRoleModules(ConfigFile.Read(path), out added);
                if (next == null) return;
                ConfigFile.Write(path, next);
                log.Info("ROLE_MODULES", "added to core.json from its roles: " + string.Join(", ", added));
            }
            catch (Exception e)
            {
                log.Error("ROLE_MODULES", "core.json's modules were not checked: " + e.GetBaseException().Message);
            }
        }

        /// <summary>The verified release, or the package's own bundle when it does not verify (a red line, never a tampered file run).</summary>
        void StartCore()
        {
            active = updates.Resolve(packagedAppDir);
            if (active.Refused != null)
            {
                red.Add("RELEASE " + active.Refused);
                log.Error("RELEASE_REFUSED", active.Refused);
                EventLogSink.Write(EventLogEntryType.Error, EventLogSink.RedCheck, "GOLD FLOW Server: " + active.Refused + ". The package's own version runs instead.");
            }
            else if (active.Version != null) log.Info("RELEASE_RUN", "release " + active.Version + " (" + active.State + ") verified; it runs");
            o.AppDir = active.AppDir;
            core = new NodeCore(o, job, log);
            core.UpdateRequested = url => ApplyUpdateAsync(url);
            // a driver print from the print module (stage 9): checked and printed on the host's own thread, answered on the core's stdin
            var thisCore = core;
            core.PrintRequested = line =>
            {
                if (driverPrint == null) driverPrint = new Printing.DriverPrintService(o.DataDir, new Printing.WindowsDriverPrinter(), log);
                driverPrint.Offer(line, thisCore.SendLine);
            };
            // the WhatsApp worker key (after the cutover): to that module only, memory only (Setup/Cutover.cs)
            try
            {
                var secret = Setup.Cutover.LoadSecret(o, new Setup.DpapiBox());
                if (secret != null) core.SetSecret(SecretLine("whatsapp", secret), "whatsapp");
            }
            catch (Exception e)
            {
                log.Error("SECRET_UNREADABLE", "whatsapp: " + e.GetType().Name);
            }
            // the offline page's code hash (stage 18, sealed by the setup): to that module only, memory only (Setup/OfflinePage.cs)
            try
            {
                var offline = Setup.OfflineAccess.Load(o, new Setup.DpapiBox());
                if (offline != null) core.SetSecret(SecretLine("offline", offline), "offline");
            }
            catch (Exception e)
            {
                log.Error("SECRET_UNREADABLE", "offline: " + e.GetType().Name);
            }
            // the read-only GitHub token of the backup copy (stage 24, sealed by the setup): to that module only, memory only (Setup/BackupSetup.cs)
            try
            {
                var backup = Setup.BackupToken.Load(o, new Setup.DpapiBox());
                if (backup != null) core.SetSecret(SecretLine(Setup.BackupToken.Module, backup), Setup.BackupToken.Module);
            }
            catch (Exception e)
            {
                log.Error("SECRET_UNREADABLE", "backup: " + e.GetType().Name);
            }
            core.Start();
        }

        /// <summary>the stdin line that gives a module its own secret</summary>
        public static string SecretLine(string module, string valueJson)
        {
            return "{\"t\":\"secret\",\"module\":" + Json.Quote(module) + ",\"name\":" + Json.Quote(module) + ",\"value\":" + valueJson + "}";
        }

        void RestartCore()
        {
            var old = core;
            core = null;
            if (old != null) old.Stop(10000);
            StartCore();
        }

        void ApplyUpdateAsync(string manifestUrl)
        {
            lock (updateGate)
            {
                if (updating || refusedUrls.Contains(manifestUrl)) return;
                updating = true;
            }
            new System.Threading.Thread(() =>
            {
                try { ApplyUpdate(manifestUrl, Fetcher(manifestUrl)); }
                finally { updating = false; }
            }) { IsBackground = true }.Start();
        }

        /// <summary>Download from the release store: the manifest's folder, HTTPS. Trust comes only from the signature checked after.</summary>
        public static Func<string, byte[]> Fetcher(string manifestUrl)
        {
            var problem = Release.CheckSource(manifestUrl);
            if (problem != null) throw new ReleaseException("release source refused: " + problem);
            var baseUri = new Uri(manifestUrl);
            return path =>
            {
                System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
                using (var wc = new System.Net.WebClient()) return wc.DownloadData(new Uri(baseUri, path));
            };
        }

        /// <summary>Stage, check, switch, restart the core on trial. Any failure: nothing is switched, and it is logged as refused.</summary>
        public void ApplyUpdate(string manifestUrl, Func<string, byte[]> fetch)
        {
            try
            {
                var expect = core != null ? HealthGate.HealthyModules(core.LatestState) : new List<string>();
                var v = updates.Stage(fetch);
                // where it came from, so the host updater (SYSTEM, no site token) fetches the install package beside it (0.24.0)
                try { HostUpdater.SaveSource(o.DataDir, v, manifestUrl); } catch (Exception e) { log.Error("UPDATE_SOURCE", e.Message); }
                if (v == active.Version) return;
                updates.Activate(v, DateTimeOffset.Now, expect);
                lastUpdate = "applied " + v;
                log.Info("UPDATE_APPLIED", "release " + v + " staged and verified; the core restarts on it (trial, " + (int)HealthGate.Window.TotalMinutes + " minutes)");
                EventLogSink.Write(EventLogEntryType.Information, EventLogSink.Started, "GOLD FLOW Server: release " + v + " applied (on trial).");
                RestartCore();
            }
            catch (Exception e)
            {
                lock (updateGate) refusedUrls.Add(manifestUrl);
                lastUpdate = "refused: " + e.Message;
                log.Error("UPDATE_REFUSED", manifestUrl + ": " + e.Message);
                if (link != null) link.Event("update_refused", new Dictionary<string, string> { { "manifestUrl", manifestUrl }, { "reason", e.Message.Length > 300 ? e.Message.Substring(0, 300) : e.Message } });
                EventLogSink.Write(EventLogEntryType.Warning, EventLogSink.RedCheck, "GOLD FLOW Server refused an update: " + e.Message);
            }
        }

        /// <summary>Every 10 s while a release is on trial: healthy → good; a module failing, or 5 minutes gone → back to the one before.</summary>
        void GateTick()
        {
            try
            {
                if (updating || active == null || active.Version == null) return;
                var since = updates.TrialSince();
                if (!since.HasValue) return;
                var verdict = HealthGate.Judge(core != null ? core.LatestState : null, updates.Expected());
                if (verdict == "healthy")
                {
                    updates.MarkGood(DateTimeOffset.Now);
                    log.Info("UPDATE_GOOD", "release " + active.Version + " passed the health gate");
                    // the site promotes a normal release to the other servers 24 hours after GOLD-SERVER sends this (§7)
                    if (link != null) link.Event("update_applied", new Dictionary<string, string> { { "version", active.Version } });
                    return;
                }
                if (verdict == "waiting" && DateTimeOffset.Now - since.Value < HealthGate.Window) return;
                var why = verdict == "unhealthy" ? "a module that was healthy before is failing" : "not healthy within " + (int)HealthGate.Window.TotalMinutes + " minutes";
                // which modules held it back, so the next look starts from the cause (16.12: MAIN's rollbacks said only "not healthy")
                var notHealthy = string.Join(", ", HealthGate.NotHealthy(core != null ? core.LatestState : null, updates.Expected()));
                if (notHealthy.Length > 200) notHealthy = notHealthy.Substring(0, 200);
                if (notHealthy.Length > 0) why += " (" + notHealthy + ")";
                var back = updates.Rollback(why, DateTimeOffset.Now);
                lastUpdate = "rolled back " + active.Version + ": " + why;
                // the site pauses this release for every server that has not taken it (§7)
                if (link != null) link.Event("rollback", new Dictionary<string, string> { { "version", active.Version }, { "reason", why } });
                log.Error("UPDATE_ROLLBACK", "release " + active.Version + ": " + why + "; back to " + (back ?? "the package's own version"));
                EventLogSink.Write(EventLogEntryType.Error, EventLogSink.RedCheck, "GOLD FLOW Server rolled back release " + active.Version + ": " + why);
                RestartCore();
            }
            catch (Exception e)
            {
                log.Error("UPDATE_GATE", e.Message);
            }
        }

        // ── local needs the host itself keeps (the owner 13.12: everything local in the server software) ──
        System.Threading.Timer localNeeds;
        volatile string timeState;
        /// <summary>the CI runner's state (role ci, Setup/CiRunner.cs) from its heartbeat, or null when the role is not ticked</summary>
        volatile string ciState;
        /// <summary>install.ps1's last log lines (redacted) while the runner is not running: they go in the hello (16.12)</summary>
        volatile string ciSetupPart;
        /// <summary>the last reason a role change's result could not be read or sent (the hello's status.rolesProblem), or null</summary>
        volatile string rolesProblem;
        DateTimeOffset shareAt = DateTimeOffset.MinValue;
        string shareLast;
        int localBusy;

        Dictionary<string, object> CoreConfig()
        {
            try { return Json.ParseObject(ConfigFile.Read(Path.Combine(o.ConfigDir, "core.json"))); }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// Every minute: the time source's state (only when "time" is listed, for the hello), and every 10 minutes Adkanit's share
        /// connected with the account the setup sealed (only when settings.adkanit.share is set). The password is never logged.
        /// </summary>
        void LocalNeedsTick()
        {
            if (System.Threading.Interlocked.Exchange(ref localBusy, 1) == 1) return;
            try
            {
                var cfg = CoreConfig();
                if (Json.Strings(cfg, "modules").Contains(Setup.TimeSource.Module))
                {
                    var st = Setup.TimeSource.State(new Setup.WindowsTimeMachine(), new Setup.WindowsFirewall());
                    var next = st.Key + (st.Value != null ? ":" + st.Value : "");
                    if (next != timeState) log.Info("TIME_SOURCE", next);
                    timeState = next;
                }
                else timeState = null;
                if (Json.Strings(cfg, "modules").Contains(Setup.CiRunner.Module))
                {
                    var next = Setup.CiRunner.State(Setup.CiRunner.ReadLogTail(Setup.CiRunner.DefaultRoot), DateTimeOffset.UtcNow);
                    if (next != ciState) { if (next == "running") log.Info("CI_RUNNER", next); else log.Warn("CI_RUNNER", next); }
                    ciState = next;
                    ciSetupPart = next == "running" ? null : Json.Array(Setup.CiRunner.SetupTail(Setup.CiRunner.DefaultRoot));
                }
                else { ciState = null; ciSetupPart = null; }
                // a role change the updater has applied (Setup/RolesRequest.cs): its result to the site, once
                string rolesWhy = null;
                var roles = link != null ? Setup.RolesRequest.PeekResult(o, DateTimeOffset.UtcNow, out rolesWhy) : null;
                if (rolesWhy != null && rolesWhy != rolesProblem) log.Warn("ROLES_REQUEST", rolesWhy);
                if (rolesWhy != null) rolesProblem = rolesWhy;
                if (roles != null)
                {
                    if (link.CommandResult(roles.Item1, roles.Item2, roles.Item3))
                    {
                        log.Info("ROLES_REQUEST", (roles.Item2 ? "applied " : "failed ") + roles.Item3);
                        Setup.RolesRequest.DropResult(o);
                        if (rolesWhy == null) rolesProblem = null;
                    }
                    else
                    {
                        var why = "the result of " + roles.Item1 + " was not taken by the site: " + (link.LastError ?? "no answer");
                        if (why != rolesProblem) log.Warn("ROLES_REQUEST", why);
                        rolesProblem = why;
                    }
                }
                var share = Json.Str(Json.Obj(Json.Obj(cfg, "settings"), "adkanit"), "share");
                if (share != null && Setup.AdkanitShare.Sealed(o) && DateTimeOffset.Now - shareAt >= TimeSpan.FromMinutes(10))
                {
                    shareAt = DateTimeOffset.Now;
                    string result;
                    try
                    {
                        var cred = Setup.AdkanitShare.Load(o, new Setup.DpapiBox());
                        if (cred == null || !string.Equals(cred[0], share, StringComparison.OrdinalIgnoreCase)) result = "no account sealed for " + share;
                        else result = Setup.AdkanitShare.Connect(share, cred[1], cred[2]) == 0 ? "connected " + share : "already connected " + share;
                    }
                    catch (Exception e) { result = "not connected " + share + ": " + e.Message; }
                    if (result != shareLast) { if (result.StartsWith("not", StringComparison.Ordinal)) log.Warn("ADKANIT_SHARE", result); else log.Info("ADKANIT_SHARE", result); }
                    shareLast = result;
                }
            }
            catch (Exception e)
            {
                log.Error("LOCAL_NEEDS", e.Message);
            }
            finally
            {
                System.Threading.Interlocked.Exchange(ref localBusy, 0);
            }
        }

        /// <summary>8B: status.security, the data drive's BitLocker as the setup read it (Setup/AtRest.cs)</summary>
        string AtRestPart { get { return Setup.AtRest.HelloPart(o); } }

        /// <summary>the time source's state word for the hello ("running" / "failed"), or null when it is not ticked</summary>
        string TimeStateWord { get { var t = timeState; return t == null ? null : t.Split(':')[0]; } }

        // ── the site (Site/SiteLink.cs): token, hello, latest, commands, events ──
        Site.SiteLink link;
        System.Threading.Timer siteTimer;
        int siteBusy;
        string tokenSent;

        void StartSiteLink()
        {
            var server = Setup.SetupRun.SavedServer(o);
            var id = server != null ? Json.Str(server, "serverId") : null;
            var site = server != null ? Json.Str(server, "site") : null;
            if (id == null || site == null)
            {
                log.Info("SITE_NOT_PAIRED", "not paired yet: no connection to the site until the first-run setup pairs this computer");
                return;
            }
            try
            {
                link = new Site.SiteLink(id, Site.SiteLink.Http(site), msg =>
                {
                    using (var key = Setup.DeviceKey.Open())
                    {
                        if (key == null) throw new InvalidOperationException("the device key is missing: pair again from the setup");
                        return Setup.DeviceKey.Sign(key, msg);
                    }
                });
            }
            catch (Exception e)
            {
                log.Error("SITE_LINK", e.Message);
                return;
            }
            siteTimer = new System.Threading.Timer(_ => SiteTick(), null, 2000, 15000);
            StartDiscovery();
        }

        // ── printer discovery (Discovery/, spec §4): only with a printing role; the network scan is its own tick and its own opt-in ──
        DiscoveryRunner discovery;
        System.Threading.Timer localTimer, networkTimer;
        DateTime installedSeen = DateTime.MinValue;

        DateTime InstalledStamp()
        {
            try
            {
                var f = Printing.PrinterInstaller.OutcomeFile(o.DataDir);
                return File.Exists(f) ? File.GetLastWriteTimeUtc(f) : new DateTime(1, 1, 2);
            }
            catch (Exception) { return new DateTime(1, 1, 2); }
        }

        DiscoveryConfig ReadDiscoveryConfig()
        {
            try { return DiscoveryConfig.From(Json.ParseObject(ConfigFile.Read(Path.Combine(o.ConfigDir, "core.json")))); }
            catch (Exception) { return new DiscoveryConfig(); }
        }

        void StartDiscovery()
        {
            discovery = new DiscoveryRunner(() => DateTimeOffset.Now, ReadDiscoveryConfig, WindowsPrinterSource.Read, () => NetworkPrinters.Targets(NetworkPrinters.OwnAddresses()), NetworkProbes.Real(),
                body => link != null ? link.Post("api/server/discovery", body) : 0, (code, msg) => { if (code.EndsWith("FAILED") || code.EndsWith("REFUSED")) log.Warn(code, msg); else log.Info(code, msg); });
            // two separate ticks; each checks the config itself, so without a printing role neither does anything
            // the SYSTEM task just installed a printer (Printing/PrinterInstaller.cs writes installed.json): the local list again at once,
            // so the site sees the new queue within a minute and may hand this server that printer's jobs (backup printing, 16.12.2026)
            localTimer = new System.Threading.Timer(_ =>
            {
                if (link == null || link.Revoked) return;
                var stamp = InstalledStamp();
                var force = stamp > installedSeen && installedSeen != DateTime.MinValue;
                if (installedSeen == DateTime.MinValue || force) installedSeen = stamp;
                discovery.TickLocal(force);
            }, null, 20000, 60000);
            networkTimer = new System.Threading.Timer(_ => { if (link != null && !link.Revoked) discovery.TickNetwork(); }, null, 45000, 60000);
        }

        void StopDiscovery()
        {
            if (discovery != null) discovery.Stop();
            if (localTimer != null) localTimer.Dispose();
            if (networkTimer != null) networkTimer.Dispose();
            localTimer = networkTimer = null;
        }

        /// <summary>One turn of the site link, never two at once.</summary>
        void SiteTick()
        {
            if (System.Threading.Interlocked.Exchange(ref siteBusy, 1) == 1) return;
            try
            {
                var wasRevoked = link.Revoked;
                var commands = link.Tick(HelloBody, Signature());
                if (link.Revoked && !wasRevoked) OnRevoked();
                if (link.Revoked) return;
                var t = link.Token;
                if (t != null && t != tokenSent && core != null)
                {
                    core.SetToken("{\"t\":\"token\",\"token\":" + Json.Quote(t) + ",\"site\":" + Json.Quote(Json.Str(Setup.SetupRun.SavedServer(o), "site")) + "}");
                    GiveErpToken(t);
                    tokenSent = t;
                }
                // the site offers a release this computer does not run (a newer one, or the version it is pinned to)
                if (link.LatestManifestUrl != null && link.LatestVersion != null && link.LatestVersion != RunningVersion) ApplyUpdateAsync(link.LatestManifestUrl);
                // a release staged by a host before 0.24.0 has no source.url yet: the site's address for the running one fills it in
                else if (link.LatestManifestUrl != null && link.LatestVersion == RunningVersion)
                    try { HostUpdater.SaveSource(o.DataDir, RunningVersion, link.LatestManifestUrl); } catch (Exception e) { log.Error("UPDATE_SOURCE", e.Message); }
                SyncProfile(link.SiteProfile);
                foreach (var c in commands) RunCommand(c.Key, c.Value);
            }
            catch (Exception e)
            {
                log.Error("SITE_TICK", e.Message);
            }
            finally
            {
                System.Threading.Interlocked.Exchange(ref siteBusy, 0);
            }
        }

        /// <summary>
        /// What a hello reports that matters: each module's state, the red lines, the release that runs and its state, the disk below
        /// 10 GB. When it changes, the hello goes at once instead of waiting for the routine one.
        /// </summary>
        string Signature()
        {
            var b = new System.Text.StringBuilder();
            try
            {
                var mods = Json.Obj(Json.ParseObject(core != null ? core.LatestState ?? "{}" : "{}"), "modules");
                if (mods != null)
                    foreach (var kv in mods.OrderBy(k => k.Key, StringComparer.Ordinal)) b.Append(kv.Key).Append('=').Append(Json.Str(kv.Value as Dictionary<string, object>, "state")).Append(';');
            }
            catch (FormatException) { }
            if (erpWatched) b.Append("erp-hashavshevet=").Append(Erp.ErpRuntime.ModuleState(erpState)).Append(';');
            if (TimeStateWord != null) b.Append("time=").Append(TimeStateWord).Append(';');
            if (ciState != null) b.Append("ci-runner=").Append(ciState).Append(';');
            b.Append("red=").Append(red.Count).Append(";release=").Append(RunningVersion).Append('/').Append(active != null ? active.State : null);
            try
            {
                var free = new DriveInfo(Path.GetPathRoot(o.DataDir)).AvailableFreeSpace / (1024L * 1024 * 1024);
                b.Append(";diskLow=").Append(free < 10 ? "1" : "0");
            }
            catch (Exception) { }
            return b.ToString();
        }

        /// <summary>the version of the Node core running now: the release, or the package's own (the host's version)</summary>
        string RunningVersion { get { return active != null && active.Version != null ? active.Version : Version; } }

        /// <summary>
        /// 7A (the owner 13.12): besides the state, the size and the last copy of the local copies, so the site (ניהול ← שרתים, the /start
        /// wizard's step 5) shows them. A closed list of fields per module: numbers, times, a mode, a short reason. Never a path, a name
        /// or anything a module did not mean for the site.
        /// </summary>
        static readonly Dictionary<string, string[]> HelloFacts = new Dictionary<string, string[]>
        {
            { "files", new[] { "mode", "files", "bytes", "capBytes", "remoteFiles", "remoteBytes", "lastSyncAt", "exportDay", "why" } },
            { "cache", new[] { "mode", "files", "bytes", "capBytes", "why" } },
            { "offline", new[] { "lan", "snapshotAt", "lastPullAt", "day", "jobs", "notes", "why" } },
            // plan item 9: the newest verified copy (its day label and when it was verified) and a short reason, for ops-watch and step 5
            { "backup", new[] { "mode", "kept", "latestDay", "newestAt", "totalBytes", "freeBytes", "why" } },
            { "adkanit", new[] { "mode", "batches", "matched", "delivered", "newest" } },
            // 15.12: the entrance clock page's private IPv4 (the XP reaches a server by its address, not its name) and its clocks
            { "kiosk", new[] { "ip", "devices", "offsetMs", "why" } },
            // 15.12: the Lumen bridge: the clock's address, its records, how far its clock is, the site's last counts
            { "lumen", new[] { "host", "records", "clockOffsetS", "lastPassAt", "sent", "mode", "added", "wouldAdd", "unknown", "why" } },
        };

        public static string HelloModule(string name, string state, Dictionary<string, object> facts)
        {
            var b = new System.Text.StringBuilder("{\"state\":" + Json.Quote(state));
            string[] keys;
            if (facts != null && HelloFacts.TryGetValue(name, out keys))
                foreach (var k in keys)
                {
                    object v;
                    if (!facts.TryGetValue(k, out v) || v == null) continue;
                    if (v is double && !double.IsNaN((double)v) && !double.IsInfinity((double)v)) b.Append(',').Append(Json.Quote(k)).Append(':').Append(((double)v).ToString("R", CultureInfo.InvariantCulture));
                    else if (v is string) { var t = (string)v; b.Append(',').Append(Json.Quote(k)).Append(':').Append(Json.Quote(t.Length > 120 ? t.Substring(0, 120) : t)); }
                }
            // Adkanit's folders as the service sees them (stage 23): the words only, never the paths
            var folders = facts != null ? Json.Obj(facts, "folders") : null;
            if (name == "adkanit" && folders != null)
                b.Append(",\"folders\":{\"drop\":").Append(Json.Quote(Json.Str(folders, "drop") ?? "none")).Append(",\"compare\":").Append(Json.Quote(Json.Str(folders, "compare") ?? "none")).Append('}');
            return b.Append('}').ToString();
        }

        /// <summary>
        /// 0.24.0: server.json keeps the profile the site gave at pairing; one saved without it (an early setup) hid the vendor-only roles
        /// (GOLD-SERVER's "ci", 15.12). The site's profile from the hello fills it in, and only that key changes.
        /// </summary>
        void SyncProfile(string profile)
        {
            try
            {
                var next = Setup.SetupRun.WithProfile(ConfigFile.Read(Setup.SetupRun.ServerFile(o)), profile);
                if (next == null) return;
                ConfigFile.Write(Setup.SetupRun.ServerFile(o), next);
                log.Info("PROFILE", "server.json profile set from the site: " + profile);
            }
            catch (Exception e) { log.Error("PROFILE", e.Message); }
        }

        /// <summary>the host updater's last state (Update/HostUpdater.cs), classic installs only: null for the package or before its first run</summary>
        string HostUpdatePart { get { return o.Packaged && HostUpdater.IsClassic(o.ProgramDir) ? HostUpdater.HelloPart(HostUpdater.UpdatesDirFor(o.ProgramDir)) : null; } }

        /// <summary>hello's body: what runs and how it is (the site keeps the module states and the disk for the servers screen)</summary>
        string HelloBody()
        {
            var cfg = (Dictionary<string, object>)null;
            try { cfg = Json.ParseObject(ConfigFile.Read(Path.Combine(o.ConfigDir, "core.json"))); } catch (Exception) { }
            var states = new List<string>();
            try
            {
                var mods = Json.Obj(Json.ParseObject(core != null ? core.LatestState ?? "{}" : "{}"), "modules");
                if (mods != null)
                    foreach (var kv in mods)
                    {
                        var st = Json.Str(kv.Value as Dictionary<string, object>, "state");
                        if (st != null) states.Add(Json.Quote(kv.Key) + ":" + HelloModule(kv.Key, st, kv.Value as Dictionary<string, object>));
                    }
            }
            catch (FormatException) { }
            if (erpWatched) states.Add("\"erp-hashavshevet\":{\"state\":" + Json.Quote(Erp.ErpRuntime.ModuleState(erpState)) + "}");
            // printers has no process of its own: discovery runs in the host, so the host reports its state (only under a printing role)
            // the time source runs in the host too (Setup/TimeSource.cs): its state when ticked
            if (TimeStateWord != null) states.Add("\"time\":{\"state\":" + Json.Quote(TimeStateWord) + "}");
            // the CI runner (role ci): its own Windows task and WSL distro, watched by its heartbeat in %ProgramData%\GoldFlowCI\logs
            if (ciState != null) states.Add("\"ci-runner\":{\"state\":" + Json.Quote(ciState) + (ciSetupPart != null ? ",\"setup\":" + ciSetupPart : "") + "}");
            if (discovery != null && ReadDiscoveryConfig().PrintingRole) states.Add("\"printers\":{\"state\":" + Json.Quote(discovery.State == "running" ? "running" : discovery.State == "idle" ? "starting" : discovery.State) + "}");
            string disk = "null";
            try
            {
                var dataDir = cfg != null ? Json.Str(cfg, "dataDir") : null;
                var root = Path.GetPathRoot(dataDir ?? o.DataDir);
                disk = "{\"freeGb\":" + (new DriveInfo(root).AvailableFreeSpace / (1024L * 1024 * 1024)).ToString(CultureInfo.InvariantCulture) + "}";
            }
            catch (Exception) { }
            return "{\"version\":" + Json.Quote(RunningVersion) + ",\"computer\":" + Json.Quote(Environment.MachineName) +
                ",\"roles\":" + Json.Array(Json.Strings(cfg, "roles")) + ",\"modules\":" + Json.Array(Json.Strings(cfg, "modules")) +
                ",\"status\":{\"host\":" + Json.Quote(Version) + ",\"green\":" + (red.Count == 0 ? "true" : "false") +
                ",\"modules\":{" + string.Join(",", states) + "},\"disk\":" + disk + (HostUpdatePart != null ? ",\"hostUpdate\":" + HostUpdatePart : "") + (AtRestPart != null ? ",\"security\":" + AtRestPart : "") +
                (rolesProblem != null ? ",\"rolesProblem\":" + Json.Quote(Setup.CiRunner.Redact(rolesProblem)) : "") + "}}";
        }

        /// <summary>The site's closed list only (rules/gold-server.ts SERVER_VERBS). What this version does not do is said, never run.</summary>
        void RunCommand(string verb, Dictionary<string, object> args)
        {
            var id = Json.Str(args, "id");
            log.Info("SITE_COMMAND", verb + " (" + id + ")");
            switch (verb)
            {
                case "pin":
                    // the site already offers only the pinned version as latest; nothing to do here but say so
                    link.CommandResult(id, true, "{\"pinned\":" + Json.Quote(Json.Str(args, "version")) + "}");
                    return;
                case "rollback":
                    var from = RunningVersion;
                    var back = updates.Rollback("asked from the site", DateTimeOffset.Now);
                    lastUpdate = "rolled back " + from + " from the site";
                    RestartCore();
                    link.Event("rollback", new Dictionary<string, string> { { "version", from }, { "reason", "asked from the site" } });
                    link.CommandResult(id, true, "{\"now\":" + Json.Quote(back ?? Version) + "}");
                    return;
                case "selftest":
                    var lines = Setup.SelfTest.Run(o, Setup.SelfTestEnv.Windows(o));
                    var redLines = lines.Where(l => l.Level == Setup.Level.Red).Select(l => l.Id).ToList();
                    link.CommandResult(id, redLines.Count == 0, "{\"red\":" + Json.Array(redLines) + ",\"lines\":" + Json.Array(lines.Select(l => l.Id + ":" + l.Level.ToString().ToLowerInvariant())) + "}");
                    return;
                case "send-logs":
                    link.CommandResult(id, true, "{\"tail\":" + Json.Quote(LogTail(3000)) + "}");
                    return;
                case Setup.RolesRequest.Verb:
                    // the owner's role change (Setup/RolesRequest.cs): queued for the SYSTEM updater; the result goes back when it has run
                    var refused = Setup.RolesRequest.Queue(o, new Setup.DpapiBox(), args, DateTimeOffset.Now);
                    if (refused != null) link.CommandResult(id, false, "{\"error\":" + Json.Quote(refused) + "}");
                    else log.Info("ROLES_REQUEST", "queued for the updater: on " + Json.Str(args, "on") + " / off " + Json.Str(args, "off"));
                    return;
                case "rediscover":
                    var found = discovery != null ? discovery.RunNow() : null;
                    link.CommandResult(id, found != null, found ?? "{\"error\":\"no printing role on this computer\"}");
                    return;
                default:
                    link.CommandResult(id, false, "{\"error\":" + Json.Quote(verb + " is not in this version") + "}");
                    return;
            }
        }

        /// <summary>the end of today's core log (written already redacted by the core), at most max characters</summary>
        string LogTail(int max)
        {
            try
            {
                var f = new DirectoryInfo(o.LogDir).GetFiles("core-*.log").OrderByDescending(x => x.LastWriteTimeUtc).FirstOrDefault();
                if (f == null) return "";
                string text;
                using (var st = new FileStream(f.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var r = new StreamReader(st, ConfigFile.Utf8NoBom)) text = r.ReadToEnd();
                return text.Length > max ? text.Substring(text.Length - max) : text;
            }
            catch (Exception e) { return e.Message; }
        }

        /// <summary>"נתק שרת" on the site: every module stops; only the log and the local status stay (spec §3).</summary>
        void OnRevoked()
        {
            red.Add("REVOKED this computer was disconnected from the site; every module is stopped. Pair it again from the setup.");
            log.Error("SITE_REVOKED", "disconnected from the site: every module stopped");
            EventLogSink.Write(EventLogEntryType.Error, EventLogSink.RedCheck, "GOLD FLOW Server was disconnected from the site (\"נתק שרת\"). Every module is stopped.");
            StopDiscovery();
            var c = core;
            core = null;
            if (c != null) c.Stop(10000);
        }

        public void Stop()
        {
            StopDiscovery();
            if (localNeeds != null) localNeeds.Dispose();
            localNeeds = null;
            if (siteTimer != null) siteTimer.Dispose();
            if (driverPrint != null) driverPrint.Dispose();
            siteTimer = null;
            if (erpTimer != null) erpTimer.Dispose();
            erpTimer = null;
            if (gate != null) gate.Dispose();
            gate = null;
            if (pipe != null) pipe.Dispose();
            if (core != null) core.Stop(10000);
            // closing the job ends whatever is left of the Node tree
            if (job != null) job.Dispose();
            if (log != null) log.Info("HOST_STOP", "stopped");
            EventLogSink.Write(EventLogEntryType.Information, EventLogSink.Stopped, "GOLD FLOW Server stopped.");
            pipe = null;
            core = null;
            job = null;
        }

        public void Dispose() { Stop(); }
    }
}
