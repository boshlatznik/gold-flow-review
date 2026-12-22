using System;
using System.IO;
using System.Linq;
using System.ServiceProcess;
using System.Threading;
using System.Windows.Forms;
using GoldFlow.Server.Setup;
using GoldFlow.Server.Ui;

namespace GoldFlow.Server
{
    /// <summary>
    /// GoldFlowServer.exe
    ///   service              (default; what the Service Control Manager runs)
    ///   console              the same host in the foreground, until Enter or Ctrl+C (development)
    ///   status               ask the running service over the pipe and print its state
    ///   check-acl            the start check alone: exit 1 when a line is red
    ///   register-eventlog    create the Event Log source (administrator)
    ///   version
    ///   app                  what the Start-menu tile runs (no argument, interactive): the first-run setup until it is done, then the
    ///                        status window; "שינוי תפקידים" goes back to the setup. Elevated (UAC): the setup sets DACLs and restarts the service
    ///   setup                the first-run setup window; with --silent, the same steps from the flags, no window (IT, and the CI install test)
    ///   selftest             the self-test, in the setup's language (--lang to choose); --json for machines. Exit 1 on any red line
    ///   status-window        the status window alone
    ///   update --manifest-url U   stage and check a signed release of the Node core, switch to it on trial, restart the service (administrator)
    ///   rollback             back to the release before, or the package's own version; restart the service (administrator)
    ///   release              which release runs, and whether it verifies
    ///   repair-services      point the Hashavshevet service (GoldFlowErp) at this exe, when it exists (install.ps1 after a move, 0.24.1)
    ///   host-update          the host's own update (Update/HostUpdater.cs): what the task "GOLD FLOW Server updater" runs as SYSTEM
    ///   cutover whatsapp [--confirm-primary] [--dry-run] [--wait-seconds N] | --undo
    ///                        move WhatsApp from host 1.2.3 (Setup/Cutover.cs); administrator
    ///   firewall-rule offline-page on|off [--offline-port N]
    ///                        the offline page's inbound rule (Setup/OfflinePage.cs): local subnet, node.exe, that port only; administrator
    ///   erp-service          what the Service Control Manager runs for GoldFlowErp, as the Hashavshevet account (Erp/ErpRuntime.cs)
    ///   erp-console          the same in the foreground (development)
    ///   erp-discover         the Windows side of the Hashavshevet discovery, printed as JSON (read only: registry, services, file dates)
    ///   erp-status           ask the ERP service over its pipe
    /// Flags: --service-name --app-dir --node --data-dir --pipe, and the setup's (see HostOptions).
    /// </summary>
    public static class Program
    {
        public static int Main(string[] args)
        {
            HostOptions o;
            try
            {
                o = HostOptions.Parse(args);
                // the Start-menu tile starts the exe with no argument; the Service Control Manager always passes "service" (AppxManifest)
                if (args.Length == 0 && Environment.UserInteractive) o.Command = "app";
                ConfigFile.ForbiddenRoot = o.ProgramDir;
            }
            catch (ArgumentException e)
            {
                Console.Error.WriteLine(e.Message);
                return 2;
            }
            switch (o.Command)
            {
                case "service":
                    ServiceBase.Run(new GoldFlowService(o));
                    return 0;
                case "console":
                    using (var rt = new HostRuntime(o))
                    {
                        rt.Start();
                        foreach (var line in rt.Red) Console.Error.WriteLine("RED " + line);
                        Console.WriteLine("GOLD FLOW Server " + HostRuntime.Version + " running on pipe " + o.PipeName + ". Enter or Ctrl+C stops it.");
                        var done = new ManualResetEvent(false);
                        Console.CancelKeyPress += (s, e) => { e.Cancel = true; done.Set(); };
                        new Thread(() => { Console.ReadLine(); done.Set(); }) { IsBackground = true }.Start();
                        done.WaitOne();
                    }
                    return 0;
                case "status":
                    try
                    {
                        Console.WriteLine(StatusPipe.Query(o.PipeName, "state"));
                        return 0;
                    }
                    catch (Exception e)
                    {
                        Console.Error.WriteLine("the service does not answer on pipe " + o.PipeName + ": " + e.Message);
                        return 1;
                    }
                case "check-acl":
                    var red = HostRuntime.StartCheck(o, System.Security.Principal.WindowsIdentity.GetCurrent().User);
                    foreach (var line in red) Console.WriteLine("RED " + line);
                    if (!red.Any()) Console.WriteLine("green");
                    return red.Any() ? 1 : 0;
                case "register-eventlog":
                    EventLogSink.Register();
                    Console.WriteLine("Event Log source \"" + EventLogSink.Source + "\" is registered in " + EventLogSink.LogName);
                    return 0;
                case "version":
                    Console.WriteLine(HostRuntime.Version);
                    return 0;
                case "app":
                    return App(o, args);
                case "setup":
                    if (o.Silent) return SilentSetup(o);
                    if (!Elevated(args)) return 0;
                    return Wizard(o) ? 0 : 1;
                case "selftest":
                    return RunSelfTest(o);
                case "update":
                case "rollback":
                case "release":
                    return ReleaseCommand(o);
                case "host-update":
                    return HostUpdateCommand(o);
                case "repair-services":
                    // install.ps1 runs it: after the move from the MSIX package (the owner 15.12, one install type) the ERP service still names
                    // the package's exe, which is gone. Its account and password are kept; only the path changes.
                    if (!IsAdmin()) { Console.Error.WriteLine("run it as an administrator"); return 1; }
                    Utf8Console();
                    Erp.ErpSetup.Repair(o, Console.WriteLine);
                    return 0;
                case "cutover":
                    return CutoverCommand(o);
                case "firewall-rule":
                    return FirewallCommand(o);
                case "erp-service":
                    ServiceBase.Run(new Erp.ErpService(o));
                    return 0;
                case "erp-console":
                    using (var rt = new Erp.ErpRuntime(o))
                    {
                        rt.Start();
                        foreach (var line in rt.Red) Console.Error.WriteLine("RED " + line);
                        Console.WriteLine("GOLD FLOW Hashavshevet " + HostRuntime.Version + " running on pipe " + o.ErpPipe + ". Enter stops it.");
                        Console.ReadLine();
                    }
                    return 0;
                case "erp-discover":
                    Utf8Console();
                    Console.WriteLine(Erp.ErpProbe.Read(new Erp.WindowsErpSource()).ToJson());
                    return 0;
                case "erp-status":
                    try
                    {
                        Console.WriteLine(StatusPipe.Query(o.ErpPipe, "state"));
                        return 0;
                    }
                    catch (Exception e)
                    {
                        Console.Error.WriteLine("the Hashavshevet service does not answer on pipe " + o.ErpPipe + ": " + e.Message);
                        return 1;
                    }
                case "status-window":
                    Application.EnableVisualStyles();
                    using (var w = new StatusWindow(o)) Application.Run(w);
                    return 0;
                default:
                    Console.Error.WriteLine("usage: GoldFlowServer.exe [service|console|status|check-acl|register-eventlog|version|app|setup|selftest|status-window] [--data-dir D] [--app-dir A] [--node N] [--pipe P] [--service-name S] [--silent --lang he|en --roles r1,r2 --data-folder F --cap-gb N --pair-code XXXX-XXXX --site URL --network-printers --offline-page --offline-code-stdin --offline-port N --time-source --files-live --offline-copy --adkanit-mode watch|parity|live --adkanit-drop D --adkanit-compare D --adkanit-share-user U --adkanit-share-password-stdin --adkanit-grant --erp-account existing|new --erp-user U --erp-password-stdin --erp-interface-dir D --ci-token-stdin] [--json] [erp-service|erp-console|erp-discover|erp-status] [update --manifest-url URL | rollback | release] [firewall-rule offline-page on|off]");
                    return 2;
            }
        }
    
        static bool IsAdmin()
        {
            return new System.Security.Principal.WindowsPrincipal(System.Security.Principal.WindowsIdentity.GetCurrent()).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }

        /// <summary>true when this process is elevated; else start it again elevated (UAC, the package's allowElevation) and say false.</summary>
        static bool Elevated(string[] args)
        {
            if (IsAdmin()) return true;
            try
            {
                var exe = System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
                var line = string.Join(" ", (args.Length == 0 ? new[] { "app" } : args).Select(a => "\"" + a.Replace("\"", "") + "\""));
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(exe, line) { Verb = "runas", UseShellExecute = true });
            }
            catch (System.ComponentModel.Win32Exception)
            {
                // the person said no to UAC: nothing changed
            }
            return false;
        }

        static int App(HostOptions o, string[] args)
        {
            if (!Elevated(args)) return 0;
            // a Store update moved the package folder: the Hashavshevet service is pointed at this exe again (no account change)
            Erp.ErpSetup.Repair(o, _ => { });
            Application.EnableVisualStyles();
            var lang = o.Lang;
            while (true)
            {
                if (!SetupRun.Done(o) && !Wizard(o, lang)) return 1;
                using (var w = new StatusWindow(o))
                {
                    Application.Run(w);
                    if (!w.ChangeRoles) return 0;
                }
                if (!Wizard(o, lang)) return 0;
            }
        }

        static bool Wizard(HostOptions o, string lang = null)
        {
            Application.EnableVisualStyles();
            lang = lang ?? o.Lang;
            // a language that turns the window's direction reopens it (SetupWizard.ReopenIn); at most twice, never a loop
            for (var i = 0; i < 3; i++)
                using (var w = new SetupWizard(o, lang))
                {
                    var r = w.ShowDialog();
                    if (r != DialogResult.Retry || w.ReopenIn == null) return r == DialogResult.OK;
                    lang = w.ReopenIn;
                }
            return false;
        }

        static void Utf8Console()
        {
            try { Console.OutputEncoding = ConfigFile.Utf8NoBom; }
            catch (Exception) { }
        }

        /// <summary>The setup from flags, no window: the same checks and steps as the wizard, then the self-test. Exit 1 when anything is red.</summary>
        static int SilentSetup(HostOptions o)
        {
            Utf8Console();
            T.Lang = T.NormalizeLang(o.Lang) ?? "he";
            if (!IsAdmin()) { Console.Error.WriteLine(T.S("setup.admin")); return 1; }
            var c = new SetupChoice
            {
                Lang = T.Lang,
                Roles = RolePlan.ParseList(o.Roles),
                CapGb = o.CapGb,
                Site = o.Site ?? SiteClient.DefaultSite,
                Code = o.PairCode,
                NetworkPrinterSearch = o.NetworkPrinters,
                OfflinePage = o.OfflinePage,
                OfflinePort = o.OfflinePort,
                TimeSource = o.TimeSource,
                FilesLive = o.FilesLive,
                OfflineCopy = o.OfflineCopy,
                BackupLive = o.BackupLive,
            };
            if (o.AdkanitMode != null || o.AdkanitDrop != null || o.AdkanitCompare != null || o.AdkanitShareUser != null || o.AdkanitGrant)
                c.Adkanit = new AdkanitChoice { Mode = o.AdkanitMode ?? "watch", DropDir = o.AdkanitDrop ?? "", CompareDir = o.AdkanitCompare ?? "", ShareUser = o.AdkanitShareUser, GrantWrite = o.AdkanitGrant };
            if (c.Roles.Contains("erp"))
            {
                c.Erp = new Erp.ErpChoice { Account = o.ErpAccount ?? Erp.ErpChoice.Existing, User = o.ErpUser, InterfaceDir = o.ErpInterfaceDir ?? Erp.ErpConfig.DefaultInterfaceDir };
                if (o.ErpPasswordStdin) c.Erp.Password = ReadSecretLine();
            }
            // after the Hashavshevet password when both are given: the code is the next line of stdin
            if (o.OfflineCodeStdin) c.OfflineCode = ReadPlainSecretLine();
            // and after that, the share's password for Adkanit's folder
            if (o.AdkanitPasswordStdin && c.Adkanit != null) c.Adkanit.SharePassword = ReadSecretLine();
            // and last, the backup copy's read-only GitHub token (stage 24)
            if (o.BackupTokenStdin) c.BackupToken = ReadPlainSecretLine();
            // and after it, the CI runner's registration token (role ci)
            if (o.CiTokenStdin) c.CiToken = ReadPlainSecretLine();
            var facts = Machine.Read();
            c.DataDir = o.DataFolder ?? DataFolder.Default(facts.Drives, o.DataDir);
            // what can never be right is said before the one-time code is used up
            var early = RolePlan.CheckBeforePairing(c.Roles);
            if (early == null && PairCode.Normalize(c.Code) == null) early = "pair.format";
            if (early == null && SiteClient.CheckSite(c.Site) != null) early = SiteClient.CheckSite(c.Site);
            if (early == null && c.Erp != null) early = Erp.ErpAccount.Check(c.Erp);
            // the existing account's name and password against Windows, before the code is used up (QA 14.12)
            if (early == null && c.Erp != null)
            {
                var account = Erp.ErpAccount.CheckOnMachine(c.Erp, Erp.ErpWindowsAccount.Exists, Erp.ErpWindowsAccount.TryLogon);
                if (account != null) { Console.Error.WriteLine(T.S(account, Erp.ErpAccount.Normalize(c.Erp.User))); return 1; }
            }
            if (early == null && c.OfflinePage && !c.Roles.Contains("main")) early = "offline.needsMain";
            if (early == null && c.OfflinePage && !string.IsNullOrEmpty(c.OfflineCode) && !OfflineAccess.ValidCode(c.OfflineCode)) early = "offline.code";
            if (early == null && (c.BackupLive || !string.IsNullOrEmpty(c.BackupToken))) early = SetupRun.CheckBackup(c, "plant", BackupToken.Sealed(o));
            if (early == null && !string.IsNullOrEmpty(c.CiToken) && !CiRunner.ValidToken(c.CiToken)) early = "ci.tokenFormat";
            if (early == null && c.Adkanit != null && c.Roles.Contains("attendance")) early = AdkanitFolders.Check(c.Adkanit, AdkanitShare.Sealed(o)).FirstOrDefault();
            if (early == null && RolePlan.KeepsData(c.Roles))
                early = DataFolder.Validate(c.DataDir, facts.Drives, o.ProgramDir, Environment.GetFolderPath(Environment.SpecialFolder.Windows)) ?? DataFolder.CheckCap(c.CapGb);
            if (early != null) { Console.Error.WriteLine(T.S(early, Catalog.MainFreeGb)); return 1; }
            PairResult pair;
            try
            {
                pair = SetupRun.Pair(c);
            }
            catch (SiteException e)
            {
                Console.Error.WriteLine(SetupRun.SiteProblem(e, c.Site));
                return 1;
            }
            Console.WriteLine(pair.Kind == "supplier" ? T.S("wiz.pair.okSupplier", pair.SupplierName ?? "", pair.PlantName) : T.S("wiz.pair.okPlant", pair.PlantName, pair.Profile));
            var problems = SetupRun.Check(c, pair.Kind, facts, o);
            if (problems.Count > 0)
            {
                foreach (var p in problems) Console.Error.WriteLine(T.S(p.Split(':')[0], Catalog.MainFreeGb) + (p.Contains(":") ? " (" + p.Split(':')[1] + ")" : ""));
                Console.Error.WriteLine(T.S("setup.codeUsed"));
                return 1;
            }
            SetupRun.Apply(c, pair, o, Console.WriteLine);
            var lines = SelfTest.Run(o, SelfTestEnv.Windows(o));
            Console.WriteLine(SelfTest.Format(lines));
            return SelfTest.AnyRed(lines) ? 1 : 0;
        }

        /// <summary>one line of stdin as a SecureString (the existing account's password for setup --silent); nothing echoed or kept</summary>
        static System.Security.SecureString ReadSecretLine()
        {
            var s = new System.Security.SecureString();
            int ch;
            while ((ch = Console.In.Read()) >= 0 && ch != '\n')
                if (ch != '\r') s.AppendChar((char)ch);
            s.MakeReadOnly();
            return s;
        }

        /// <summary>one line of stdin as text (the offline code: only its hash is ever kept); nothing echoed</summary>
        static string ReadPlainSecretLine()
        {
            var b = new System.Text.StringBuilder();
            int ch;
            while ((ch = Console.In.Read()) >= 0 && ch != '\n')
                if (ch != '\r') b.Append((char)ch);
            return b.ToString().Trim();
        }

        /// <summary>firewall-rule offline-page on|off: the one privileged verb of stage 18 (spec §2, §9); a name outside it is refused</summary>
        static int FirewallCommand(HostOptions o)
        {
            Utf8Console();
            var saved = SetupRun.Saved(o);
            T.Lang = T.NormalizeLang(o.Lang) ?? T.NormalizeLang(saved != null ? Json.Str(saved, "lang") : null) ?? "he";
            if (o.Rest.Count != 2 || o.Rest[0] != "offline-page" || (o.Rest[1] != "on" && o.Rest[1] != "off")) { Console.Error.WriteLine("usage: GoldFlowServer.exe firewall-rule offline-page on|off [--offline-port N]"); return 2; }
            if (!IsAdmin()) { Console.Error.WriteLine(T.S("setup.admin")); return 1; }
            try
            {
                foreach (var key in OfflineFirewall.Apply(o, o.Rest[1] == "on", o.OfflinePort, new WindowsFirewall())) Console.WriteLine(T.S(key, o.OfflinePort));
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine(T.S("offline.ruleFailed", e.GetBaseException().Message));
                return 1;
            }
        }

        static int RunSelfTest(HostOptions o)
        {
            Utf8Console();
            var saved = SetupRun.Saved(o);
            T.Lang = T.NormalizeLang(o.Lang) ?? T.NormalizeLang(saved != null ? Json.Str(saved, "lang") : null) ?? "he";
            var lines = SelfTest.Run(o, SelfTestEnv.Windows(o));
            Console.WriteLine(o.JsonOut ? SelfTest.ToJson(lines) : SelfTest.Format(lines));
            return SelfTest.AnyRed(lines) ? 1 : 0;
        }

        static int ReleaseCommand(HostOptions o)
        {
            var store = new Update.UpdateStore(o.DataDir, Update.Release.CompiledKeys(), HostRuntime.Version);
            try
            {
                if (o.Command == "release")
                {
                    var a = store.Resolve(o.AppDir);
                    Console.WriteLine(a.Refused ?? (a.Version != null ? "release " + a.Version + " (" + a.State + ") verified" : "the package's own version"));
                    return a.Refused == null ? 0 : 1;
                }
                if (!IsAdmin()) { Console.Error.WriteLine("run it as an administrator"); return 1; }
                if (o.Command == "update")
                {
                    var v = store.Stage(HostRuntime.Fetcher(o.ManifestUrl));
                    store.Activate(v, DateTimeOffset.Now);
                    Console.WriteLine("release " + v + " staged, verified and active (on trial)");
                }
                else Console.WriteLine("now running: " + (store.Rollback("asked from the command line", DateTimeOffset.Now) ?? "the package's own version"));
                SetupRun.RestartService(Console.WriteLine);
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine(e.Message);
                return 1;
            }
        }

        /// <summary>
        /// One run of the host updater (classic install, task "GOLD FLOW Server updater" as SYSTEM, every 30 minutes). It writes one line to
        /// the host log and exits; the installer it starts runs on by itself (install.ps1 stops this exe's processes, so this one is gone).
        /// </summary>
        static int HostUpdateCommand(HostOptions o)
        {
            if (!IsAdmin()) { Console.Error.WriteLine("run it as an administrator (the task runs it as SYSTEM)"); return 1; }
            var log = new HostLog(o.LogDir);
            var updatesDir = Update.HostUpdater.UpdatesDirFor(o.ProgramDir);
            var env = new Update.HostUpdateEnv
            {
                DataDir = o.DataDir,
                ProgramDir = o.ProgramDir,
                UpdatesDir = updatesDir,
                HostVersion = HostRuntime.Version,
                Classic = Update.HostUpdater.IsClassic(o.ProgramDir),
                Trusted = Update.Release.CompiledKeys(),
                Download = u =>
                {
                    System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
                    using (var wc = new System.Net.WebClient()) return wc.DownloadData(u);
                },
                RunInstaller = Update.HostUpdater.StartInstaller,
                ServiceState = () =>
                {
                    try { using (var sc = new ServiceController(o.ServiceName)) return sc.Status == ServiceControllerStatus.Running ? "running" : "stopped"; }
                    catch (InvalidOperationException) { return null; }
                },
            };
            // the owner's role change from the site's servers page (Setup/RolesRequest.cs), before the update: when one ran, the
            // update waits for the next run (the service has just restarted, and the CI runner may have taken long)
            try
            {
                var pair = Setup.SetupRun.SavedPair(Setup.SetupRun.SavedServer(o), Setup.SetupRun.DeviceKeyHere());
                if (Setup.RolesRequest.RunPending(o, new Setup.DpapiBox(), pair, (c, p, line) => Setup.SetupRun.Apply(c, p, o, line, keepErp: true)))
                {
                    log.Info("ROLES_REQUEST", "applied a role change from the site; the update check waits for the next run");
                    Console.WriteLine("roles applied");
                    return 0;
                }
            }
            catch (Exception e)
            {
                log.Error("ROLES_REQUEST", e.Message);
            }
            // the plant printers this server is missing (the owner 16.12.2026: a backup print server must have them; Printing/PrinterInstaller.cs).
            // Only with the print role (the print module writes wanted.json); it only adds, and a failure never stops the update check.
            try
            {
                var core = Json.ParseObject(ConfigFile.Read(Path.Combine(o.ConfigDir, "core.json")));
                if (Json.Strings(core, "modules").Contains("print"))
                    Printing.PrinterInstaller.RunFromData(o.DataDir, new Printing.WindowsPrinterSystem(), () => DateTimeOffset.Now, (c, m) => log.Info(c, m));
            }
            catch (Exception e)
            {
                log.Error("PRINTERS_INSTALL", e.GetType().Name + ": " + e.Message);
            }
            try
            {
                var r = new Update.HostUpdater(env).Run();
                var line = r.State + (r.Target != null ? " " + r.Target : "") + (r.Why != null ? ": " + r.Why : "");
                if (r.State == "failed" || r.State == "rolled-back") log.Error("HOST_UPDATE", line); else log.Info("HOST_UPDATE", line);
                Console.WriteLine(line);
                return r.State == "failed" ? 1 : 0;
            }
            catch (Exception e)
            {
                log.Error("HOST_UPDATE", e.Message);
                Console.Error.WriteLine(e.Message);
                return 1;
            }
        }

        static int CutoverCommand(HostOptions o)
        {
            Utf8Console();
            var saved = SetupRun.Saved(o);
            T.Lang = T.NormalizeLang(o.Lang) ?? T.NormalizeLang(saved != null ? Json.Str(saved, "lang") : null) ?? "he";
            if (o.Rest.Count != 1 || o.Rest[0] != "whatsapp") { Console.Error.WriteLine("usage: GoldFlowServer.exe cutover whatsapp [--confirm-primary] [--dry-run] [--wait-seconds N] | --undo"); return 2; }
            if (!IsAdmin()) { Console.Error.WriteLine(T.S("setup.admin")); return 1; }
            var c = new Cutover(o, new WindowsOldHost(), new DpapiBox(), () => SetupRun.RestartService(Console.WriteLine), () => Cutover.StateOverPipe(o), Console.WriteLine);
            if (o.Undo) { c.Undo(null); return 0; }
            return c.Run(o.ConfirmPrimary, o.DryRun, TimeSpan.FromSeconds(Math.Max(10, o.WaitSeconds))) ? 0 : 1;
        }
}
}
