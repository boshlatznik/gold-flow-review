using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security;
using System.Security.Cryptography;
using System.Security.Principal;
using GoldFlow.Server.Setup;

namespace GoldFlow.Server.Erp
{
    /// <summary>
    /// The Hashavshevet page of the setup (docs/specs/gold-flow-server.md §2): which Windows account the ERP service runs as. the owner 7.12
    /// (§13 q2, "כן"): on MAIN SERVER, the account that runs the Hashavshevet tasks there today, so it is the default; a new local account
    /// `goldflow-erp` is the other choice, for a computer that has no such account. The password lives only in a SecureString.
    /// </summary>
    public sealed class ErpChoice
    {
        public const string Existing = "existing";
        public const string New = "new";

        public string Account = Existing;
        /// <summary>the existing account: ".\name", "COMPUTER\name", "DOMAIN\name" or "name@domain"</summary>
        public string User;
        public SecureString Password;
        public string InterfaceDir = ErpConfig.DefaultInterfaceDir;
    }

    public static class ErpAccount
    {
        public const string NewAccountName = "goldflow-erp";
        /// <summary>a full Windows path: C:\… or \\server\share\…, no character Windows refuses in a path</summary>
        static readonly System.Text.RegularExpressions.Regex WindowsPath = new System.Text.RegularExpressions.Regex(@"^(?:[A-Za-z]:\\|\\\\[^\\/:*?""<>|]+\\)[^/:*?""<>|]*$");

        /// <summary>
        /// Windows' own accounts: the ERP service never runs as one of them (spec §2: never SYSTEM, never the main service's). The local
        /// Administrator is a real logon with a password, not one of them: at Gold Letter it runs the Hashavshevet tasks today and holds
        /// the SQL rights (the owner 14.12.2026, MAIN SERVER: ".\Administrator" was refused). It is accepted, yellow, like any administrator.
        /// </summary>
        static readonly string[] BuiltIn = { "system", "localsystem", "local system", "localservice", "local service", "networkservice", "network service", "guest", "defaultaccount" };

        /// <summary>"name" → ".\name"; the rest as it is, trimmed</summary>
        public static string Normalize(string user)
        {
            var u = (user ?? "").Trim();
            if (u.Length == 0) return u;
            return u.Contains("\\") || u.Contains("@") ? u : ".\\" + u;
        }

        /// <summary>the account the service runs as (for the Service Control Manager and the config; never with a password)</summary>
        public static string AccountName(ErpChoice c)
        {
            return c.Account == ErpChoice.New ? ".\\" + NewAccountName : Normalize(c.User);
        }

        /// <summary>a text key when the choice cannot be used, else null</summary>
        public static string Check(ErpChoice c)
        {
            if (c == null) return "erp.accountMode";
            if (c.Account != ErpChoice.Existing && c.Account != ErpChoice.New) return "erp.accountMode";
            if (!WindowsPath.IsMatch((c.InterfaceDir ?? "").Trim())) return "erp.interfaceDir";
            if (c.Account == ErpChoice.New) return null;
            var u = Normalize(c.User);
            if (u.Length == 0) return "erp.userMissing";
            var bare = u.Contains("\\") ? u.Substring(u.LastIndexOf('\\') + 1) : u.Contains("@") ? u.Substring(0, u.IndexOf('@')) : u;
            var domain = u.Contains("\\") ? u.Substring(0, u.IndexOf('\\')) : "";
            if (bare.Length == 0 || u.Count(ch => ch == '\\') > 1 || u.Count(ch => ch == '@') > 1 || bare.IndexOfAny(new[] { '"', '/', '[', ']', ':', ';', '|', '=', ',', '+', '*', '?', '<', '>' }) >= 0) return "erp.userFormat";
            if (BuiltIn.Contains(bare.ToLowerInvariant()) || domain.Equals("NT AUTHORITY", StringComparison.OrdinalIgnoreCase) || domain.Equals("NT SERVICE", StringComparison.OrdinalIgnoreCase)) return "erp.userBuiltIn";
            if (bare.Equals(NewAccountName, StringComparison.OrdinalIgnoreCase)) return null;
            if (c.Password == null || c.Password.Length == 0) return "erp.passwordMissing";
            return null;
        }

        /// <summary>
        /// The existing account checked against Windows on the page's "Next", before anything is installed (QA 14.12: a typo in the name
        /// or the password showed only at the end, as Windows' English words, "No mapping between account names and security IDs was
        /// done", or as a service that does not start). `exists` resolves the name; `logon` tries the password and returns Windows' error
        /// number (0 = right). A logon type this computer refuses (1385) still proves the password. An error that says nothing about the
        /// account (a domain that does not answer) does not block: the apply step says it.
        /// </summary>
        public static string CheckOnMachine(ErpChoice c, Func<string, bool> exists, Func<string, SecureString, int> logon)
        {
            if (c == null || c.Account != ErpChoice.Existing) return null;
            var account = Normalize(c.User);
            var bare = account.Contains("\\") ? account.Substring(account.LastIndexOf('\\') + 1) : account;
            if (bare.Equals(NewAccountName, StringComparison.OrdinalIgnoreCase)) return null;
            if (!exists(account)) return "erp.userNotFound";
            if (c.Password == null || c.Password.Length == 0) return "erp.passwordMissing";
            switch (logon(account, c.Password))
            {
                case 0: case 1385: return null;
                case 1317: return "erp.userNotFound";
                case 1326: return "erp.passwordWrong";
                case 1331: case 1793: return "erp.accountDisabled";
                case 1909: return "erp.accountLocked";
                case 1330: case 1907: return "erp.passwordExpired";
                default: return null;
            }
        }

        /// <summary>A password for the new account that nobody is shown: 32 characters, from the system's random generator.</summary>
        public static SecureString NewPassword()
        {
            const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", lower = "abcdefghijkmnopqrstuvwxyz", digits = "23456789", marks = "!#%+-.=?@^_~";
            var all = upper + lower + digits + marks;
            var s = new SecureString();
            var bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            for (var i = 0; i < bytes.Length; i++)
            {
                // the first four from each class, so Windows' complexity rule always holds
                var set = i == 0 ? upper : i == 1 ? lower : i == 2 ? digits : i == 3 ? marks : all;
                s.AppendChar(set[bytes[i] % set.Length]);
            }
            s.MakeReadOnly();
            return s;
        }
    }

    /// <summary>
    /// Where the ERP service keeps its own files: %ProgramData%\GOLD FLOW Server ERP\ (config, logs, the discovery), its own root with
    /// its own protected DACL (SYSTEM, Administrators, the ERP account). Not under the main service's root: that one grants LocalService
    /// and the main start check requires LocalService on every file under it, and the ERP account must have no right there (§2).
    /// </summary>
    public static class ErpConfig
    {
        public const string ServiceName = "GoldFlowErp";
        public const string PipeName = "GoldFlowErp";
        public const string DefaultInterfaceDir = @"C:\hash\rep\goldflow";
        /// <summary>the import file Hashavshevet's "הגדרת יבוא נתונים אוטומטי" makes (only its path, size and date are read)</summary>
        public static string DefaultImportFile(Func<string, string> env = null)
        {
            env = env ?? Environment.GetEnvironmentVariable;
            return (env("ProgramData") ?? @"C:\ProgramData").TrimEnd('\\') + @"\GoldFlow\gold-flow-import.bat";
        }

        public static string File(string erpDir) { return Path.Combine(erpDir, "config", "erp.json"); }

        /// <summary>
        /// the ERP service's own settings: no password, no key; written by the setup, read by the service. `site` is the paired site
        /// (stage 14): the only address the queries part sends its hashes to, whatever token the main service hands it
        /// </summary>
        public static string Json(string account, bool? admin, string interfaceDir, string importFile, DateTimeOffset at, string site = null)
        {
            return "{\n  \"account\": " + Server.Json.Quote(account) +
                ",\n  \"site\": " + Server.Json.Quote(site) +
                ",\n  \"accountIsAdmin\": " + (admin.HasValue ? (admin.Value ? "true" : "false") : "null") +
                ",\n  \"interfaceDir\": " + Server.Json.Quote(interfaceDir) +
                ",\n  \"importFile\": " + Server.Json.Quote(importFile) +
                ",\n  \"version\": " + Server.Json.Quote(HostRuntime.Version) +
                ",\n  \"at\": " + Server.Json.Quote(at.ToString("o", CultureInfo.InvariantCulture)) + "\n}\n";
        }

        public static Dictionary<string, object> Read(string erpDir)
        {
            try { return Server.Json.ParseObject(ConfigFile.Read(File(erpDir))); }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// The ERP core's config: the one module, and its settings, the Windows facts of this start among them. The module adds the
        /// folders and the interface folder. Only the ERP service writes it, in its own root.
        /// </summary>
        public static string CoreJson(ErpFacts facts, Dictionary<string, object> cfg, Func<string, string> env = null)
        {
            var iface = Server.Json.Str(cfg, "interfaceDir") ?? DefaultInterfaceDir;
            var import = Server.Json.Str(cfg, "importFile") ?? DefaultImportFile(env);
            // the parts of this version: discovery (stage 13) and the queries in watch mode (stage 14), both read only
            return "{\n  \"roles\": [\"erp\"],\n  \"modules\": [\"erp-hashavshevet\"],\n  \"settings\": {\n    \"erp-hashavshevet\": {\"parts\":[\"discovery\",\"queries\"],\"queries\":{\"mode\":\"watch\"},\"everyHours\":6,\"interfaceDir\":" +
                Server.Json.Quote(iface) + ",\"importFile\":" + Server.Json.Quote(import) + ",\"facts\":" + facts.ToJson() + "}\n  }\n}\n";
        }
    }

    /// <summary>What the setup needs from Windows for the ERP service; WindowsErpMachine for real, a fake in the tests.</summary>
    public interface IErpMachine
    {
        void CreateOrReset(string name, SecureString password);
        SecurityIdentifier Sid(string account);
        bool? IsAdministrator(SecurityIdentifier sid);
        void GrantLogonAsService(SecurityIdentifier sid);
        /// <summary>the ERP root with its protected DACL (RootDacl, this one folder)</summary>
        void RootDacl(string root, SecurityIdentifier sid);
        void WriteConfig(string file, string text);
        void InstallService(string binaryPath, string account, SecureString password);
        /// <summary>null when it runs, else a text key (erp.logonFailed, erp.notStarted)</summary>
        string StartService();
        /// <summary>false when there is no such service</summary>
        bool DisableService();
        bool ServiceExists();
    }

    public sealed class WindowsErpMachine : IErpMachine
    {
        public void CreateOrReset(string name, SecureString password) { ErpWindowsAccount.CreateOrReset(name, password); }
        public SecurityIdentifier Sid(string account) { return ErpWindowsAccount.Sid(account); }
        public bool? IsAdministrator(SecurityIdentifier sid) { return ErpWindowsAccount.IsAdministrator(sid); }
        public void GrantLogonAsService(SecurityIdentifier sid) { ErpWindowsAccount.GrantLogonAsService(sid); }
        public void RootDacl(string root, SecurityIdentifier sid) { Setup.RootDacl.Apply(root, sid); }
        public void WriteConfig(string file, string text) { ConfigFile.Write(file, text); }
        public void InstallService(string binaryPath, string account, SecureString password) { ErpServiceControl.Install(ErpConfig.ServiceName, binaryPath, account, password); }
        public bool ServiceExists() { return ErpServiceControl.Config(ErpConfig.ServiceName).HasValue; }
        public bool DisableService() { return ErpServiceControl.Disable(ErpConfig.ServiceName); }

        public string StartService()
        {
            try
            {
                using (var sc = new System.ServiceProcess.ServiceController(ErpConfig.ServiceName))
                {
                    if (sc.Status == System.ServiceProcess.ServiceControllerStatus.Running) sc.Stop();
                    sc.WaitForStatus(System.ServiceProcess.ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
                    sc.Start();
                    sc.WaitForStatus(System.ServiceProcess.ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
                    return null;
                }
            }
            catch (Exception e)
            {
                return ErpServiceControl.IsLogonFailure(e) ? "erp.logonFailed" : "erp.notStarted";
            }
        }
    }

    /// <summary>
    /// The setup's step for the Hashavshevet role, after the main config is written:
    ///   ticked: the account (made for a new one) → "Log on as a service" → the ERP root and its DACL → its config (no password) →
    ///   the GoldFlowErp service with the account and the password (handed to the Service Control Manager only) → started;
    ///   unticked: a GoldFlowErp service that exists is stopped and disabled. Nothing is deleted.
    /// Discovery and the queries are read-only; nothing here touches Hashavshevet, its folders or SQL.
    /// </summary>
    public static class ErpSetup
    {
        public static string BinaryPath(HostOptions o)
        {
            var extra = new List<string>();
            if (!IsDefaultErpDir(o)) { extra.Add("--erp-dir"); extra.Add("\"" + o.ErpDir + "\""); }
            if (o.ErpPipe != ErpConfig.PipeName) { extra.Add("--erp-pipe"); extra.Add(o.ErpPipe); }
            return ErpServiceControl.BinaryPath(Path.Combine(o.ProgramDir, "GoldFlowServer.exe"), extra);
        }

        static bool IsDefaultErpDir(HostOptions o)
        {
            return string.Equals(o.ErpDir, HostOptions.DefaultErpDir(null), StringComparison.OrdinalIgnoreCase);
        }

        /// <returns>the problems, as text keys (empty: the ERP service runs)</returns>
        public static List<string> Apply(SetupChoice c, HostOptions o, IErpMachine m, Action<string> progress)
        {
            var problems = new List<string>();
            if (!c.Roles.Contains("erp"))
            {
                if (m.ServiceExists() && m.DisableService()) progress(T.S("erp.apply.disabled"));
                return problems;
            }
            var erp = c.Erp ?? new ErpChoice();
            var bad = ErpAccount.Check(erp);
            if (bad != null) { problems.Add(bad); return problems; }
            var account = ErpAccount.AccountName(erp);
            var password = erp.Password;
            var made = false;
            if (erp.Account == ErpChoice.New)
            {
                progress(T.S("erp.apply.newAccount", ErpAccount.NewAccountName));
                password = ErpAccount.NewPassword();
                made = true;
                m.CreateOrReset(ErpAccount.NewAccountName, password);
            }
            try
            {
                progress(T.S("erp.apply.account", account));
                var sid = m.Sid(account);
                var admin = m.IsAdministrator(sid);
                if (admin == true) progress(T.S("erp.apply.admin"));
                m.GrantLogonAsService(sid);
                progress(T.S("erp.apply.folder", o.ErpDir));
                m.RootDacl(o.ErpDir, sid);
                m.WriteConfig(ErpConfig.File(o.ErpDir), ErpConfig.Json(account, admin, erp.InterfaceDir.Trim(), ErpConfig.DefaultImportFile(), DateTimeOffset.Now, c.Site));
                progress(T.S("erp.apply.service"));
                m.InstallService(BinaryPath(o), account, password);
            }
            finally
            {
                // the password is the Service Control Manager's now; ours goes
                if (made) password.Dispose();
                if (erp.Password != null) erp.Password.Dispose();
                erp.Password = null;
            }
            var start = m.StartService();
            if (start != null) problems.Add(start);
            else progress(T.S("erp.apply.started"));
            return problems;
        }

        /// <summary>
        /// At every start of the elevated app: the package folder moves with each Store update, so the service's command line is set to
        /// this exe again when it points elsewhere. No account and no password change.
        /// </summary>
        public static void Repair(HostOptions o, Action<string> log)
        {
            try
            {
                var cfg = ErpServiceControl.Config(ErpConfig.ServiceName);
                if (!cfg.HasValue) return;
                var want = BinaryPath(o);
                if (string.Equals(cfg.Value.Value, want, StringComparison.OrdinalIgnoreCase)) return;
                ErpServiceControl.SetBinaryPath(ErpConfig.ServiceName, want);
                log(T.S("erp.apply.repaired"));
            }
            catch (Exception e)
            {
                log(T.S("erp.apply.repairFailed", e.Message));
            }
        }
    }
}
