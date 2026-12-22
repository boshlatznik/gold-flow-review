using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.ServiceProcess;
using System.Text;

namespace GoldFlow.Server.Setup
{
    /// <summary>What the person chose in the first-run setup (or on the command line, silent).</summary>
    public sealed class SetupChoice
    {
        public string Lang = "he";
        public List<string> Roles = new List<string>();
        public string DataDir;
        public int CapGb = 100;
        public string Site = SiteClient.DefaultSite;
        public string Code;
        /// <summary>"לחפש מדפסות גם ברשת": a separate tick under a printing role, off by default (spec §4)</summary>
        public bool NetworkPrinterSearch;
        /// <summary>
        /// "מצב לא מקוון" (stage 18): a separate tick under the main server role, off by default. On: the offline module (the read-only
        /// copy and the LAN page), its firewall rule, and the page's sign-in code (only its hash is kept, sealed). Opening the port is
        /// the owner's own yes (spec §9), so nothing of it happens unless this is ticked.
        /// </summary>
        public bool OfflinePage;
        /// <summary>the offline page's code as typed (6 to 12 digits); empty on a re-run = keep the sealed one. Never written as it is</summary>
        public string OfflineCode;
        public int OfflinePort = OfflineFirewall.DefaultPort;
        /// <summary>
        /// "מקור זמן למחשבי המפעל" (the owner 13.12.2026): this computer serves the time to the plant's computers (TimeSource.cs). A tick of
        /// a plant computer, off by default; unticking puts the Windows Time values back as they were.
        /// </summary>
        public bool TimeSource;
        /// <summary>
        /// 7A (the owner 13.12): the local copies for real. "עותק חי של קבצי האתר": the files mirror takes what is new and makes the nightly
        /// export (settings.files.mode live; watch = only count). Under the main server role; off = watch, as before.
        /// </summary>
        public bool FilesLive;
        /// <summary>7A: the offline copy (jobs on the floor, queues, today's notes) kept on this computer, with no LAN page and no open port</summary>
        public bool OfflineCopy;
        /// <summary>
        /// Stage 24 (plan item 9, the owner 13.12): "this computer keeps the plant's backup copy". Under the main server role; on = the backup
        /// module live (the site takes its copy as the plant's), off = watch beside the old script.
        /// </summary>
        public bool BackupLive;
        /// <summary>the read-only GitHub token as typed; empty on a re-run = keep the sealed one. Sealed, then cleared; never written as it is</summary>
        public string BackupToken;
        /// <summary>the CI runner's registration token as typed (one hour, from GitHub's new-runner page); empty on a re-run = keep the runner
        /// set up before. Handed to install.ps1 on stdin, then cleared; never written</summary>
        public string CiToken;
        /// <summary>the attendance role's page (stage 23): Adkanit's folders, the mode, a share's account. null = keep what was saved</summary>
        public AdkanitChoice Adkanit;
        /// <summary>the Hashavshevet role's account (Erp/ErpSetup.cs); its password only as a SecureString, handed to the Service Control Manager</summary>
        public Erp.ErpChoice Erp;
    }

    /// <summary>
    /// The setup's work, the same for the wizard and for `setup --silent`:
    ///   pair (a new device key, POST /api/server/pair) → the two root folders with their DACL (RootDacl, roots only) → config\core.json
    ///   (only the ticked roles' modules), config\setup.json, config\server.json, all UTF-8 without a BOM → restart the service so the core
    ///   reads them. Every file goes under %ProgramData%\GOLD FLOW Server or the data folder; ConfigFile refuses the install folder.
    /// </summary>
    public static class SetupRun
    {
        public const string ServiceName = "GoldFlowServer";
        /// <summary>the firewall and the secret box the apply step uses (the real ones; the tests swap in stand-ins)</summary>
        public static Func<IFirewall> Firewall = () => new WindowsFirewall();
        public static Func<ISecretBox> Box = () => new DpapiBox();
        /// <summary>the Windows Time service the time source tick sets (the tests swap in a stand-in)</summary>
        public static Func<ITimeMachine> Time = () => new WindowsTimeMachine();
        /// <summary>the folder rights of the attendance page: grant / revoke LocalService's write right (the tests swap in stand-ins)</summary>
        public static Action<string> GrantWrite = AdkanitFolders.Grant;
        public static Action<string> RevokeWrite = AdkanitFolders.Revoke;
        /// <summary>BitLocker on the data drive (AtRest.cs); the tests swap in a stand-in</summary>
        public static Func<string, string> BitLocker = AtRest.BitLocker;
        /// <summary>the CI runner role's scripts and its root (CiRunner.cs; the tests swap in a stand-in and a temp folder)</summary>
        public static Func<ICiMachine> Ci = () => new WindowsCiMachine();
        public static Func<string> CiRoot = () => CiRunner.DefaultRoot;
        public static Func<CiFacts> CiFactsNow = CiRunner.Read;

        /// <summary>the offline copy runs: its own tick or the offline page's (the page needs the copy), with the main server role</summary>
        public static bool OfflineCopyOn(SetupChoice c, string kind)
        {
            return OfflineOn(c, kind) || (c.OfflineCopy && kind == "plant" && c.Roles.Contains("main"));
        }

        /// <summary>the time source may be on: the tick, on a plant computer</summary>
        public static bool TimeOn(SetupChoice c, string kind)
        {
            return c.TimeSource && kind == "plant";
        }

        /// <summary>the backup module runs here: the main server role (RolePlan: main → backup, monitor, cache, files)</summary>
        public static bool BackupOn(SetupChoice c, string kind)
        {
            return RolePlan.Modules(c.Roles, kind).Contains(Setup.BackupToken.Module);
        }

        /// <summary>the attendance page counts: the role ticked on a plant computer</summary>
        public static bool AdkanitOn(SetupChoice c, string kind)
        {
            return kind == "plant" && c.Roles.Contains("attendance");
        }

        /// <summary>the offline page may be on: the tick, on a plant computer with the main server role</summary>
        public static bool OfflineOn(SetupChoice c, string kind)
        {
            return c.OfflinePage && kind == "plant" && c.Roles.Contains("main");
        }

        public static string SetupFile(HostOptions o) { return Path.Combine(o.ConfigDir, "setup.json"); }
        public static string ServerFile(HostOptions o) { return Path.Combine(o.ConfigDir, "server.json"); }
        public static string CoreFile(HostOptions o) { return Path.Combine(o.ConfigDir, "core.json"); }

        public static bool Done(HostOptions o)
        {
            try { return Json.ParseObject(ConfigFile.Read(SetupFile(o))) != null; }
            catch (Exception) { return false; }
        }

        /// <summary>The setup as it was saved, or null.</summary>
        public static Dictionary<string, object> Saved(HostOptions o)
        {
            try { return Json.ParseObject(ConfigFile.Read(SetupFile(o))); }
            catch (Exception) { return null; }
        }

        public static Dictionary<string, object> SavedServer(HostOptions o)
        {
            try { return Json.ParseObject(ConfigFile.Read(ServerFile(o))); }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// The pairing saved by an earlier setup, to run the setup again without a new code (QA 14.12: every "run the setup again" asked
        /// for a new code, made a new device key and left the old row on the site as a second server). null when server.json is missing
        /// or incomplete, or the device key is gone (then only a new code can connect this computer).
        /// </summary>
        public static PairResult SavedPair(Dictionary<string, object> server, bool deviceKeyHere)
        {
            if (server == null || !deviceKeyHere) return null;
            var id = Json.Str(server, "serverId");
            var kind = Json.Str(server, "kind");
            var site = Json.Str(server, "site");
            if (string.IsNullOrEmpty(id) || (kind != "plant" && kind != "supplier") || SiteClient.CheckSite(site) != null) return null;
            return new PairResult
            {
                ServerId = id,
                Kind = kind,
                Profile = Json.Str(server, "profile"),
                PlantName = Json.Str(server, "plantName") ?? "",
                SupplierName = Json.Str(server, "supplierName"),
                PairedAt = Json.Str(server, "pairedAt") ?? "",
            };
        }

        /// <summary>
        /// The choice as the last setup saved it (setup.json, and core.json for the attendance folders): what "שינוי תפקידים" opens with,
        /// and what a role change from the site (RolesRequest.cs) starts from. Secrets are never in it: a sealed token stays sealed.
        /// </summary>
        public static void FillFromSaved(SetupChoice choice, Dictionary<string, object> saved, HostOptions o)
        {
            if (saved == null) return;
            choice.Roles = Json.Strings(saved, "roles");
            choice.DataDir = Json.Str(saved, "dataDir");
            choice.NetworkPrinterSearch = Flag(saved, "networkPrinterSearch");
            choice.OfflinePage = Flag(saved, "offlinePage");
            choice.FilesLive = Flag(saved, "filesLive");
            choice.OfflineCopy = Flag(saved, "offlineCopy");
            choice.TimeSource = Flag(saved, "timeSource");
            choice.BackupLive = Flag(saved, "backupLive");
            Dictionary<string, object> core = null;
            try { core = Json.ParseObject(ConfigFile.Read(CoreFile(o))); } catch (Exception) { }
            choice.Adkanit = SavedAdkanit(saved, core);
            var erpAccount = Json.Str(saved, "erpAccount");
            if (erpAccount != null)
                choice.Erp = erpAccount == ".\\" + Server.Erp.ErpAccount.NewAccountName ? new Server.Erp.ErpChoice { Account = Server.Erp.ErpChoice.New } : new Server.Erp.ErpChoice { User = erpAccount };
        }

        static bool Flag(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v is bool && (bool)v;
        }

        /// <summary>the site's page that makes a pairing code (the owner 10.12: a link, never "go to … → …")</summary>
        public const string ServersPath = "manage?tab=servers";
        /// <summary>the site's page with the install line and the files</summary>
        public const string DownloadsPath = "downloads";

        /// <summary>a page of the site the setup is connected to (or the default site): "https://site/manage?tab=servers"</summary>
        public static string SiteLink(string site, string path)
        {
            var s = SiteClient.CheckSite(site) == null ? site.Trim().TrimEnd('/') : SiteClient.DefaultSite;
            return s + "/" + path;
        }

        /// <summary>the site's refusal in words, with what to do next and the link to the page that makes a code; the detail last</summary>
        public static string SiteProblem(SiteException e, string site)
        {
            var text = T.S(e.Key, SiteLink(site, ServersPath));
            return string.IsNullOrEmpty(e.Message) ? text : text + " (" + e.Message + ")";
        }

        /// <summary>
        /// The apply step stopped on an exception: what stopped it in words, then what to do (QA 14.12: it was Windows' text alone). An
        /// account Windows does not know and a refused right are said plainly; the rest keeps Windows' words after the explanation.
        /// </summary>
        public static string ApplyFailed(Exception e, string logDir)
        {
            var b = e.GetBaseException();
            string why;
            if (b is System.Security.Principal.IdentityNotMappedException) why = T.S("apply.why.account");
            else if (b is UnauthorizedAccessException) why = T.S("apply.why.denied", b.Message);
            else if (b is IOException) why = T.S("apply.why.file", b.Message);
            else why = b.Message;
            return T.S("apply.failed", why) + Environment.NewLine + T.S("apply.failedNext", logDir);
        }

        /// <summary>the classic install's uninstall.ps1 next to the exe (installer/classic), or null for the MSIX package</summary>
        public static string ClassicUninstall(string programDir)
        {
            var f = Path.Combine(programDir ?? "", "uninstall.ps1");
            return File.Exists(f) ? f : null;
        }

        /// <summary>the line that removes the classic install, for PowerShell as administrator (the program never starts PowerShell)</summary>
        public static string ClassicUninstallLine(string script)
        {
            return "powershell -ExecutionPolicy Bypass -File \"" + script + "\"";
        }

        /// <summary>the device key of an earlier pairing is still on this computer (Windows only; false when it can't be read)</summary>
        public static bool DeviceKeyHere()
        {
            try { using (var k = DeviceKey.Open()) return k != null; }
            catch (Exception) { return false; }
        }

        /// <summary>Pairing: a new non-exportable device key, then the code. The site creates the server row; nothing secret is kept.</summary>
        public static PairResult Pair(SetupChoice c, Func<string> publicKey = null)
        {
            var raw = PairCode.Normalize(c.Code);
            if (raw == null) throw new SiteException("pair.format", c.Code ?? "");
            var client = new SiteClient(c.Site);
            var pk = publicKey != null ? publicKey() : DeviceKey.PublicKeyBase64(DeviceKey.Create(RootDacl.LocalService));
            return client.Pair(PairCode.Format(raw), pk, Environment.MachineName, OsName(), HostRuntime.Version);
        }

        public static string OsName()
        {
            return "Windows " + Environment.OSVersion.Version.ToString();
        }

        public static string CoreJson(SetupChoice c, string kind)
        {
            var modules = RolePlan.Modules(c.Roles, kind);
            if (OfflineCopyOn(c, kind) && !modules.Contains("offline")) modules.Add("offline");
            // the time source runs in the host (no Node process), like printers: listed so the hello and the self-test report it
            if (TimeOn(c, kind) && !modules.Contains(Setup.TimeSource.Module)) modules.Add(Setup.TimeSource.Module);
            var keeps = RolePlan.KeepsData(c.Roles);
            var b = new StringBuilder();
            b.Append("{\n  \"roles\": ").Append(Json.Array(Catalog.Roles.Select(r => r.Id).Where(c.Roles.Contains)));
            b.Append(",\n  \"modules\": ").Append(Json.Array(modules));
            b.Append(",\n  \"kind\": ").Append(Json.Quote(kind));
            b.Append(",\n  \"dataDir\": ").Append(keeps ? Json.Quote(c.DataDir) : "null");
            b.Append(",\n  \"dataCapGb\": ").Append(keeps ? c.CapGb.ToString(CultureInfo.InvariantCulture) : "null");
            b.Append(",\n  \"settings\": {");
            var settings = new List<string>();
            if (modules.Contains("printers")) settings.Add("\n    \"printers\": { \"network\": " + (c.NetworkPrinterSearch ? "true" : "false") + " }");
            if (modules.Contains("adkanit") && c.Adkanit != null) settings.Add("\n    \"adkanit\": " + AdkanitFolders.SettingsJson(c.Adkanit));
            if (modules.Contains("files")) settings.Add("\n    \"files\": { \"mode\": " + Json.Quote(c.FilesLive ? "live" : "watch") + " }");
            if (modules.Contains(Setup.BackupToken.Module))
                settings.Add("\n    \"backup\": { \"mode\": " + Json.Quote(c.BackupLive ? "live" : "watch") + ", \"keepDays\": " + Setup.BackupToken.KeepDays.ToString(CultureInfo.InvariantCulture) + " }");
            if (modules.Contains("offline"))
                settings.Add(OfflineOn(c, kind)
                    ? "\n    \"offline\": { \"lan\": true, \"port\": " + c.OfflinePort.ToString(CultureInfo.InvariantCulture) + " }"
                    : "\n    \"offline\": { \"lan\": false }");
            if (settings.Count > 0) b.Append(string.Join(",", settings)).Append("\n  ");
            b.Append("}\n}\n");
            return b.ToString();
        }

        public static string SetupJson(SetupChoice c, string kind, DateTimeOffset at)
        {
            var keeps = RolePlan.KeepsData(c.Roles);
            return "{\n  \"lang\": " + Json.Quote(c.Lang) +
                ",\n  \"roles\": " + Json.Array(Catalog.Roles.Select(r => r.Id).Where(c.Roles.Contains)) +
                ",\n  \"kind\": " + Json.Quote(kind) +
                ",\n  \"dataDir\": " + (keeps ? Json.Quote(c.DataDir) : "null") +
                ",\n  \"dataCapGb\": " + (keeps ? c.CapGb.ToString(CultureInfo.InvariantCulture) : "null") +
                ",\n  \"networkPrinterSearch\": " + (c.NetworkPrinterSearch ? "true" : "false") +
                ",\n  \"offlinePage\": " + (OfflineOn(c, kind) ? "true" : "false") +
                ",\n  \"filesLive\": " + (c.FilesLive && c.Roles.Contains("main") ? "true" : "false") +
                ",\n  \"offlineCopy\": " + (OfflineCopyOn(c, kind) ? "true" : "false") +
                ",\n  \"timeSource\": " + (TimeOn(c, kind) ? "true" : "false") +
                ",\n  \"backupLive\": " + (c.BackupLive && BackupOn(c, kind) ? "true" : "false") +
                ",\n  \"adkanit\": " + (AdkanitOn(c, kind) && c.Adkanit != null ? AdkanitSaved(c.Adkanit) : "null") +
                ",\n  \"erpAccount\": " + (c.Roles.Contains("erp") && c.Erp != null ? Json.Quote(Server.Erp.ErpAccount.AccountName(c.Erp)) : "null") +
                ",\n  \"version\": " + Json.Quote(HostRuntime.Version) +
                ",\n  \"at\": " + Json.Quote(at.ToString("o", CultureInfo.InvariantCulture)) + "\n}\n";
        }

        /// <summary>setup.json's "adkanit": what the page shows again on the next run, and the folder whose right the setup gave</summary>
        public static string AdkanitSaved(AdkanitChoice a)
        {
            return "{ \"mode\": " + Json.Quote(a.Mode) + ", \"dropDir\": " + Json.Quote(a.DropDir ?? "") + ", \"compareDir\": " + Json.Quote(a.CompareDir ?? "") +
                ", \"shareUser\": " + Json.Quote(a.ShareUser) + ", \"grantedDir\": " + Json.Quote(a.GrantedDir) + " }";
        }

        /// <summary>the attendance page as the last setup saved it (setup.json), else as core.json had it (set by hand before stage 23), else null</summary>
        public static AdkanitChoice SavedAdkanit(Dictionary<string, object> setup, Dictionary<string, object> core)
        {
            var a = Json.Obj(setup, "adkanit") ?? Json.Obj(Json.Obj(core, "settings"), "adkanit");
            if (a == null) return null;
            var granted = Json.Str(a, "grantedDir");
            return new AdkanitChoice
            {
                Mode = AdkanitFolders.Modes.Contains(Json.Str(a, "mode")) ? Json.Str(a, "mode") : "watch",
                DropDir = Json.Str(a, "dropDir") ?? "",
                CompareDir = Json.Str(a, "compareDir") ?? "",
                ShareUser = Json.Str(a, "shareUser"),
                GrantWrite = granted != null,
                GrantedDir = granted,
            };
        }

        /// <summary>
        /// settings.whatsapp of the core.json before, carried into the new one when WhatsApp is still a ticked role; settings.adkanit too
        /// when the setup did not write its own (a run with no attendance page: the folders set before stay); settings.backup merged: the
        /// mode the setup chose, the rest (a compareDir, a keepDays) as it was (BackupToken.Settings)
        /// </summary>
        public static string KeepModuleSettings(string newCore, Dictionary<string, object> before)
        {
            var next = Json.ParseObject(newCore);
            var modules = Json.Strings(next, "modules");
            var settings = Json.Obj(next, "settings");
            var changed = false;
            foreach (var m in new[] { "whatsapp", "adkanit" })
            {
                var kept = Json.Obj(Json.Obj(before, "settings"), m);
                if (kept == null || !modules.Contains(m)) continue;
                if (settings == null) next["settings"] = settings = new Dictionary<string, object>();
                if (m == "adkanit" && settings.ContainsKey(m)) continue;
                settings[m] = kept;
                changed = true;
            }
            var oldBackup = Json.Obj(Json.Obj(before, "settings"), Setup.BackupToken.Module);
            var newBackup = Json.Obj(settings, Setup.BackupToken.Module);
            if (oldBackup != null && newBackup != null && modules.Contains(Setup.BackupToken.Module))
            {
                settings[Setup.BackupToken.Module] = Setup.BackupToken.Settings(oldBackup, Json.Str(newBackup, "mode") == "live");
                changed = true;
            }
            return changed ? Json.Write(next) + "\n" : newCore;
        }

        /// <summary>server.json with the site's profile, or null when nothing changes (no file, a profile that is not the catalog's, the same one)</summary>
        public static string WithProfile(string serverJson, string profile)
        {
            if (string.IsNullOrEmpty(profile) || !Catalog.ProfileNames().Contains(profile)) return null;
            Dictionary<string, object> o;
            try { o = Json.ParseObject(serverJson ?? ""); }
            catch (FormatException) { return null; }
            if (Json.Str(o, "profile") == profile || string.IsNullOrEmpty(Json.Str(o, "serverId"))) return null;
            o["profile"] = profile;
            return Json.Write(o) + "\n";
        }

        /// <summary>What the site said at pairing, without anything secret (there is nothing secret in it).</summary>
        public static string ServerJson(PairResult p, string site, DateTimeOffset at)
        {
            return "{\n  \"serverId\": " + Json.Quote(p.ServerId) +
                ",\n  \"site\": " + Json.Quote(site.TrimEnd('/')) +
                ",\n  \"kind\": " + Json.Quote(p.Kind) +
                ",\n  \"profile\": " + Json.Quote(p.Profile) +
                ",\n  \"plantName\": " + Json.Quote(p.PlantName) +
                ",\n  \"supplierName\": " + Json.Quote(p.SupplierName) +
                ",\n  \"key\": " + Json.Quote(DeviceKey.KeyName) +
                ",\n  \"pairedAt\": " + Json.Quote(!string.IsNullOrEmpty(p.PairedAt) ? p.PairedAt : at.ToString("o", CultureInfo.InvariantCulture)) + "\n}\n";
        }

        /// <summary>Check the choice against the pairing's kind and this computer. Text keys; empty = it can be applied.</summary>
        public static List<string> Check(SetupChoice c, string kind, MachineFacts facts, HostOptions o)
        {
            var problems = RolePlan.Check(c.Roles, kind, facts);
            if (RolePlan.KeepsData(c.Roles))
            {
                var e = DataFolder.Validate(c.DataDir, facts.Drives, o.ProgramDir, Environment.GetFolderPath(Environment.SpecialFolder.Windows));
                if (e != null) problems.Add(e);
                var cap = DataFolder.CheckCap(c.CapGb);
                if (cap != null) problems.Add(cap);
            }
            if (c.Roles.Contains("erp"))
            {
                var e = Server.Erp.ErpAccount.Check(c.Erp);
                if (e != null) problems.Add(e);
            }
            var off = CheckOffline(c, kind, OfflineAccess.Sealed(o));
            if (off != null) problems.Add(off);
            if (c.TimeSource && kind != "plant") problems.Add("time.plantOnly");
            var bk = CheckBackup(c, kind, Setup.BackupToken.Sealed(o));
            if (bk != null) problems.Add(bk);
            if (AdkanitOn(c, kind)) problems.AddRange(AdkanitFolders.Check(c.Adkanit, AdkanitShare.Sealed(o)));
            var ci = CiRunner.Check(CiRunner.On(c.Roles, kind), c.CiToken, CiRunner.Installed(CiRoot()));
            if (ci != null) problems.Add(ci);
            return problems;
        }

        /// <summary>the offline tick: only with the main server role on a plant computer, and with a code (or one already sealed)</summary>
        public static string CheckOffline(SetupChoice c, string kind, bool alreadySealed)
        {
            if (!c.OfflinePage) return null;
            if (kind != "plant" || !c.Roles.Contains("main")) return "offline.needsMain";
            if (string.IsNullOrEmpty(c.OfflineCode)) return alreadySealed ? null : "offline.code";
            if (!OfflineAccess.ValidCode(c.OfflineCode)) return "offline.code";
            if (c.OfflinePort < 1024 || c.OfflinePort > 65535) return "offline.port";
            return null;
        }

        /// <summary>
        /// The backup tick and token (stage 24): live needs the main server role; a token typed must look like one. No token is fine
        /// (0.28.4, the owner 16.12): the module copies through the paired site, which holds the one GitHub token (Vercel GITHUB_RESTORE_TOKEN).
        /// </summary>
        public static string CheckBackup(SetupChoice c, string kind, bool alreadySealed)
        {
            if (!string.IsNullOrEmpty(c.BackupToken) && !Setup.BackupToken.Valid(c.BackupToken)) return "backup.tokenFormat";
            if (!c.BackupLive) return null;
            if (!BackupOn(c, kind)) return "backup.needsMain";
            return null;
        }

        /// <summary>
        /// Folders, DACLs, config, service restart. Elevated, Windows. keepErp: a role change from the site (RolesRequest.cs) leaves the
        /// Hashavshevet service as it is (its account's password is typed only on the computer, so it can't be set up again from here).
        /// </summary>
        public static void Apply(SetupChoice c, PairResult pair, HostOptions o, Action<string> progress, bool keepErp = false)
        {
            var at = DateTimeOffset.Now;
            var previous = Saved(o);
            progress(T.S("apply.folders"));
            RootDacl.Apply(o.DataDir, RootDacl.LocalService);
            Directory.CreateDirectory(o.ConfigDir);
            Directory.CreateDirectory(o.LogDir);
            if (RolePlan.KeepsData(c.Roles)) RootDacl.Apply(c.DataDir, RootDacl.LocalService);
            // 8B: is the data drive encrypted (BitLocker)? Read here, elevated; the service reports this answer in hello
            if (RolePlan.KeepsData(c.Roles))
            {
                var drive = AtRest.DriveOf(c.DataDir);
                ConfigFile.Write(AtRest.File(o), AtRest.Json(drive, BitLocker(drive), at));
            }
            progress(T.S("apply.config"));
            ConfigFile.Write(ServerFile(o), ServerJson(pair, c.Site, at));
            // running the setup again keeps what the cutover set (WhatsApp live): a role change must not put WhatsApp back to watch
            // while host 1.2.3's task is off
            Dictionary<string, object> before = null;
            try { before = Json.ParseObject(ConfigFile.Read(CoreFile(o))); } catch (Exception) { }
            // a run with no attendance page (setup --silent without its flags) keeps the folders set before
            if (c.Adkanit == null && AdkanitOn(c, pair.Kind)) c.Adkanit = SavedAdkanit(previous, before);
            ApplyAdkanit(c, pair.Kind, o, previous, progress);
            ApplyBackup(c, pair.Kind, o, progress);
            ConfigFile.Write(CoreFile(o), KeepModuleSettings(CoreJson(c, pair.Kind), before));
            ConfigFile.Write(SetupFile(o), SetupJson(c, pair.Kind, at));
            ApplyOffline(c, pair.Kind, o, progress);
            ApplyKiosk(c, pair.Kind, o, progress);
            ApplyTime(c, pair.Kind, o, progress);
            // the Event Log source (Application, "GOLD FLOW Server") needs an administrator: the setup is the one elevated step
            try { EventLogSink.Register(); }
            catch (Exception e) { progress(T.S("apply.noEventLog", e.Message)); }
            progress(T.S("apply.service"));
            RestartService(progress);
            // the Hashavshevet role: its own service under its own account (or, unticked, that service turned off)
            if (!keepErp)
            {
                var erp = Server.Erp.ErpSetup.Apply(c, o, new Server.Erp.WindowsErpMachine(), progress);
                foreach (var key in erp) progress(T.S(key));
            }
            // last: the CI runner takes the longest (the distro and the runners, up to 40 minutes) and nothing of the plant waits for it
            ApplyCi(c, pair.Kind, progress);
        }

        /// <summary>
        /// The CI runner (role "ci", CiRunner.cs): ticked with a token = set up (or set up again); ticked without = kept as it is; unticked =
        /// removed when it was here. The token goes to install.ps1 on stdin and is cleared here either way. A failure is said, never thrown.
        /// </summary>
        public static void ApplyCi(SetupChoice c, string kind, Action<string> progress)
        {
            var token = c.CiToken;
            c.CiToken = null;
            try
            {
                var on = CiRunner.On(c.Roles, kind);
                if (on && !string.IsNullOrEmpty(token)) progress(T.S("ci.installing"));
                var facts = on ? CiFactsNow() : null;
                var mem = CiRunner.MemoryGb(facts != null ? facts.RamBytes : 0);
                foreach (var key in CiRunner.Apply(on, token, CiRoot(), Environment.MachineName, mem, Ci(), progress)) progress(T.S(key, CiRunner.TaskName, CiRoot()));
            }
            catch (Exception e)
            {
                progress(T.S("ci.error", e.GetBaseException().Message));
            }
        }

        /// <summary>
        /// The offline page (stage 18): ticked = the code's hash sealed (when a new code was typed) and the firewall rule on; not ticked
        /// = the rule removed and the sealed hash deleted. Before the service restarts, so the module finds both. A firewall that refuses
        /// is said, and the page then stays unreachable from the LAN (the safe side).
        /// </summary>
        public static void ApplyOffline(SetupChoice c, string kind, HostOptions o, Action<string> progress)
        {
            var on = OfflineOn(c, kind);
            if (on && !string.IsNullOrEmpty(c.OfflineCode))
            {
                OfflineAccess.Seal(o, Box(), c.OfflineCode);
                progress(T.S("offline.codeSealed"));
            }
            c.OfflineCode = null;
            if (!on) OfflineAccess.Remove(o);
            try
            {
                foreach (var key in OfflineFirewall.Apply(o, on, c.OfflinePort, Firewall())) progress(T.S(key, c.OfflinePort));
            }
            catch (Exception e)
            {
                progress(T.S("offline.ruleFailed", e.GetBaseException().Message));
            }
        }

        /// <summary>
        /// The entrance clock page (role "kiosk"): ticked = its firewall rule on (local subnet, port 8788, node.exe); not ticked = the rule
        /// removed. A firewall that refuses is said; the page is then reachable only from this computer (the safe side).
        /// </summary>
        public static void ApplyKiosk(SetupChoice c, string kind, HostOptions o, Action<string> progress)
        {
            try
            {
                foreach (var key in KioskFirewall.Apply(o, KioskFirewall.On(c.Roles, kind), Firewall())) progress(T.S(key, KioskFirewall.Port));
            }
            catch (Exception e)
            {
                progress(T.S("kiosk.ruleFailed", e.GetBaseException().Message));
            }
        }

        /// <summary>
        /// The backup token (stage 24): a token typed = sealed for this computer (DPAPI), before the service restarts so the host hands
        /// it to the module; the main server role unticked = the sealed token deleted (no module left to use it). Cleared either way.
        /// </summary>
        public static void ApplyBackup(SetupChoice c, string kind, HostOptions o, Action<string> progress)
        {
            try
            {
                if (BackupOn(c, kind) && !string.IsNullOrEmpty(c.BackupToken))
                {
                    Setup.BackupToken.Seal(o, Box(), c.BackupToken);
                    progress(T.S("backup.tokenSealed"));
                }
                else if (!BackupOn(c, kind) && Setup.BackupToken.Sealed(o))
                {
                    Setup.BackupToken.Remove(o);
                    progress(T.S("backup.tokenRemoved"));
                }
            }
            catch (Exception e)
            {
                progress(T.S("backup.tokenFailed", e.GetBaseException().Message));
            }
            c.BackupToken = null;
            if (BackupOn(c, kind)) progress(T.S(c.BackupLive ? "backup.live" : "backup.watch", Setup.BackupToken.KeepDays));
        }

        /// <summary>
        /// The time source (TimeSource.cs): ticked = the Windows Time values set (what was there saved first) and the UDP 123 rule on;
        /// not ticked = the saved values put back and the rule removed. Refused or failed is said; the rest of the setup goes on.
        /// </summary>
        public static void ApplyTime(SetupChoice c, string kind, HostOptions o, Action<string> progress)
        {
            try
            {
                foreach (var key in Setup.TimeSource.Apply(o, TimeOn(c, kind), Time(), Firewall())) progress(T.S(key, Setup.TimeSource.NtpPort));
            }
            catch (Exception e)
            {
                progress(T.S("time.failed", e.GetBaseException().Message));
            }
        }

        /// <summary>
        /// The attendance page (stage 23): a share's account sealed (only when a password was typed) or removed (no share any more), and
        /// LocalService's write right on a local drop folder given (the tick) or taken back from the folder the setup gave it to before.
        /// The role unticked: both undone. Never anything else on Adkanit's folder.
        /// </summary>
        public static void ApplyAdkanit(SetupChoice c, string kind, HostOptions o, Dictionary<string, object> previous, Action<string> progress)
        {
            var on = AdkanitOn(c, kind) && c.Adkanit != null;
            var prevGranted = Json.Str(Json.Obj(previous, "adkanit"), "grantedDir");
            var a = c.Adkanit;
            var share = on ? AdkanitFolders.Share(a) : null;
            try
            {
                if (share != null && a.SharePassword != null && a.SharePassword.Length > 0)
                {
                    AdkanitShare.Seal(o, Box(), share, a.ShareUser, a.SharePassword);
                    progress(T.S("adkanit.shareSealed", share));
                }
                else if (share == null && AdkanitShare.Sealed(o))
                {
                    AdkanitShare.Remove(o);
                    progress(T.S("adkanit.shareRemoved"));
                }
            }
            catch (Exception e)
            {
                progress(T.S("adkanit.shareFailed", e.GetBaseException().Message));
            }
            if (a != null) a.SharePassword = null;
            var want = on && a.GrantWrite && !string.IsNullOrEmpty(a.DropDir) && !AdkanitFolders.IsUnc(a.DropDir) ? a.DropDir : null;
            if (prevGranted != null && !string.Equals(prevGranted, want, StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    RevokeWrite(prevGranted);
                    progress(T.S("adkanit.revoked", prevGranted));
                }
                catch (Exception e)
                {
                    progress(T.S("adkanit.grantFailed", prevGranted, e.GetBaseException().Message));
                }
            }
            if (a != null) a.GrantedDir = null;
            if (want == null) return;
            try
            {
                if (!Directory.Exists(want)) { progress(T.S("adkanit.grantMissing", want)); return; }
                GrantWrite(want);
                a.GrantedDir = want;
                progress(T.S("adkanit.granted", want));
            }
            catch (Exception e)
            {
                progress(T.S("adkanit.grantFailed", want, e.GetBaseException().Message));
            }
        }

        /// <summary>Restart the service so the core reads the new config. Not installed (a developer's machine): said, not hidden.</summary>
        public static void RestartService(Action<string> progress)
        {
            ServiceController sc = null;
            try
            {
                sc = new ServiceController(ServiceName);
                var status = sc.Status;
                if (status != ServiceControllerStatus.Stopped && status != ServiceControllerStatus.StopPending)
                {
                    sc.Stop();
                    sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
                }
                sc.Refresh();
                if (sc.Status == ServiceControllerStatus.StopPending) sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
            }
            catch (InvalidOperationException e)
            {
                progress(T.S("apply.noService", e.Message));
            }
            catch (System.ServiceProcess.TimeoutException)
            {
                progress(T.S("apply.serviceSlow"));
            }
            finally
            {
                if (sc != null) sc.Dispose();
            }
        }
    }
}
