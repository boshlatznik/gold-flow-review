using System;
using System.Collections.Generic;
using System.IO;

namespace GoldFlow.Server
{
    /// <summary>
    /// Where things are. The defaults are the installed layout (docs/specs/gold-flow-server.md §1):
    ///   C:\Program Files\GOLD FLOW Server\GoldFlowServer.exe, current\runtime\node.exe, current\app\core.mjs
    ///   %ProgramData%\GOLD FLOW Server\ config\ logs\
    /// The flags exist for development and for the CI service test, which installs the host on a runner with its own folders.
    ///
    /// The MSIX package (installer/, the owner 1.12) has no `current` junction: the package folder is read-only and holds app\ and runtime\
    /// next to the exe. That layout is found by itself (Packaged). Nothing is ever written under the program folder: the data folder may
    /// not be inside it (Parse refuses), and ConfigFile refuses to write there.
    ///
    /// The setup's own flags (setup --silent): --lang he|en, --roles main,print,…, --data-folder D:\GoldFlowServer, --cap-gb 100,
    /// --pair-code XXXX-XXXX, --site https://…, --network-printers, --offline-page --offline-code-stdin [--offline-port N]; selftest --json.
    /// </summary>
    public sealed class HostOptions
    {
        public string Command = "service";
        public string ServiceName = "GoldFlowServer";
        public string ProgramDir;
        public string AppDir;
        public string NodePath;
        public string DataDir;
        public string PipeName = "GoldFlowServer";
        public int RestartFirstMs = 10000;
        public int RestartMaxMs = 300000;
        public List<string> Rest = new List<string>();
        /// <summary>the MSIX layout: ProgramDir\app, ProgramDir\runtime\node.exe, no junction; the folder is Windows' own, read-only</summary>
        public bool Packaged;
        public bool Silent;
        public bool JsonOut;
        public string Lang;
        public string Roles;
        public string DataFolder;
        public int CapGb = 100;
        public string PairCode;
        public string Site;
        public bool NetworkPrinters;
        /// <summary>setup --silent: the offline page's tick (stage 18); its code from one line of stdin, never the command line</summary>
        public bool OfflinePage;
        public bool OfflineCodeStdin;
        public int OfflinePort = Setup.OfflineFirewall.DefaultPort;
        /// <summary>setup --silent: the time source tick (the owner 13.12)</summary>
        public bool TimeSource;
        /// <summary>setup --silent, 7A: the files mirror live, the offline copy kept (no LAN page)</summary>
        public bool FilesLive, OfflineCopy;
        /// <summary>setup --silent: the attendance page (stage 23); null = keep what was set before. The share's password from stdin only</summary>
        public string AdkanitMode, AdkanitDrop, AdkanitCompare, AdkanitShareUser;
        public bool AdkanitGrant, AdkanitPasswordStdin;
        /// <summary>setup --silent, stage 24: this computer keeps the plant's backup copy (live); the GitHub token from stdin only</summary>
        public bool BackupLive, BackupTokenStdin;
        /// <summary>setup --silent, role ci: the runner's registration token from stdin only (the last line, after the backup token)</summary>
        public bool CiTokenStdin;
        public string ManifestUrl;
        public bool Undo;
        public bool DryRun;
        public bool ConfirmPrimary;
        public int WaitSeconds = 120;
        /// <summary>the ERP service's own root (Erp/ErpSetup.cs ErpConfig): %ProgramData%\GOLD FLOW Server ERP</summary>
        public string ErpDir;
        public string ErpPipe = "GoldFlowErp";
        /// <summary>which service the Node core belongs to (GF_SERVICE): "main", or "erp" for GoldFlowErp</summary>
        public string CoreService = "main";
        /// <summary>setup --silent with the Hashavshevet role: existing (the default, the owner 7.12) or new</summary>
        public string ErpAccount;
        public string ErpUser;
        /// <summary>the existing account's password is read from one line of stdin, never from the command line (§9)</summary>
        public bool ErpPasswordStdin;
        public string ErpInterfaceDir;

        public static string DefaultErpDir(Func<string, string> env)
        {
            env = env ?? Environment.GetEnvironmentVariable;
            return Path.Combine(env("ProgramData") ?? @"C:\ProgramData", "GOLD FLOW Server ERP");
        }

        public string ConfigDir { get { return Path.Combine(DataDir, "config"); } }
        public string LogDir { get { return Path.Combine(DataDir, "logs"); } }

        /// <summary>path is dir or inside it (case-insensitive, either slash)</summary>
        public static bool Inside(string path, string dir)
        {
            if (string.IsNullOrEmpty(path) || string.IsNullOrEmpty(dir)) return false;
            Func<string, string> n = p => Path.GetFullPath(p).Replace('\\', '/').TrimEnd('/') + "/";
            return n(path).StartsWith(n(dir), StringComparison.OrdinalIgnoreCase);
        }

        public static HostOptions Parse(string[] args, string exeDir = null, Func<string, string> env = null, Func<string, bool> fileExists = null)
        {
            env = env ?? Environment.GetEnvironmentVariable;
            exeDir = exeDir ?? AppDomain.CurrentDomain.BaseDirectory;
            var o = new HostOptions { ProgramDir = exeDir.TrimEnd('\\', '/') };
            var i = 0;
            if (args.Length > 0 && !args[0].StartsWith("--", StringComparison.Ordinal)) o.Command = args[i++].ToLowerInvariant();
            for (; i < args.Length; i++)
            {
                var a = args[i];
                Func<string> next = () =>
                {
                    if (i + 1 >= args.Length) throw new ArgumentException(a + " needs a value");
                    return args[++i];
                };
                switch (a)
                {
                    case "--service-name": o.ServiceName = next(); break;
                    case "--app-dir": o.AppDir = next(); break;
                    case "--node": o.NodePath = next(); break;
                    case "--data-dir": o.DataDir = next(); break;
                    case "--pipe": o.PipeName = next(); break;
                    case "--restart-first-ms": o.RestartFirstMs = int.Parse(next()); break;
                    case "--silent": o.Silent = true; break;
                    case "--json": o.JsonOut = true; break;
                    case "--lang": o.Lang = next(); break;
                    case "--roles": o.Roles = next(); break;
                    case "--data-folder": o.DataFolder = next(); break;
                    case "--cap-gb": o.CapGb = int.Parse(next(), System.Globalization.CultureInfo.InvariantCulture); break;
                    case "--pair-code": o.PairCode = next(); break;
                    case "--site": o.Site = next(); break;
                    case "--network-printers": o.NetworkPrinters = true; break;
                    case "--offline-page": o.OfflinePage = true; break;
                    case "--offline-code-stdin": o.OfflineCodeStdin = true; break;
                    case "--offline-port": o.OfflinePort = int.Parse(next(), System.Globalization.CultureInfo.InvariantCulture); break;
                    case "--offline-code":
                        throw new ArgumentException("--offline-code: a code never goes on the command line (every user of the computer sees it); use --offline-code-stdin");
                    case "--time-source": o.TimeSource = true; break;
                    case "--files-live": o.FilesLive = true; break;
                    case "--offline-copy": o.OfflineCopy = true; break;
                    case "--adkanit-mode": o.AdkanitMode = next(); break;
                    case "--adkanit-drop": o.AdkanitDrop = next(); break;
                    case "--adkanit-compare": o.AdkanitCompare = next(); break;
                    case "--adkanit-share-user": o.AdkanitShareUser = next(); break;
                    case "--adkanit-grant": o.AdkanitGrant = true; break;
                    case "--adkanit-share-password-stdin": o.AdkanitPasswordStdin = true; break;
                    case "--backup-live": o.BackupLive = true; break;
                    case "--backup-token-stdin": o.BackupTokenStdin = true; break;
                    case "--backup-token":
                        throw new ArgumentException("--backup-token: a token never goes on the command line; use --backup-token-stdin");
                    case "--ci-token-stdin": o.CiTokenStdin = true; break;
                    case "--ci-token":
                        throw new ArgumentException("--ci-token: a token never goes on the command line; use --ci-token-stdin");
                    case "--adkanit-share-password":
                        throw new ArgumentException("--adkanit-share-password: a password never goes on the command line; use --adkanit-share-password-stdin");
                    case "--manifest-url": o.ManifestUrl = next(); break;
                    case "--undo": o.Undo = true; break;
                    case "--dry-run": o.DryRun = true; break;
                    case "--confirm-primary": o.ConfirmPrimary = true; break;
                    case "--erp-dir": o.ErpDir = next(); break;
                    case "--erp-pipe": o.ErpPipe = next(); break;
                    case "--erp-account": o.ErpAccount = next(); break;
                    case "--erp-user": o.ErpUser = next(); break;
                    case "--erp-password-stdin": o.ErpPasswordStdin = true; break;
                    case "--erp-interface-dir": o.ErpInterfaceDir = next(); break;
                    case "--erp-password":
                        throw new ArgumentException("--erp-password: a password never goes on the command line (every user of the computer sees it); use --erp-password-stdin");
                    case "--wait-seconds": o.WaitSeconds = int.Parse(next(), System.Globalization.CultureInfo.InvariantCulture); break;
                    default:
                        if (a.StartsWith("--", StringComparison.Ordinal)) throw new ArgumentException("unknown flag " + a);
                        o.Rest.Add(a);
                        break;
                }
            }
            var exists = fileExists ?? File.Exists;
            o.Packaged = !Directory.Exists(Path.Combine(o.ProgramDir, "current")) && exists(Path.Combine(o.ProgramDir, "app", "core.mjs"));
            var layout = o.Packaged ? o.ProgramDir : Path.Combine(o.ProgramDir, "current");
            if (o.AppDir == null) o.AppDir = Path.Combine(layout, "app");
            if (o.NodePath == null) o.NodePath = Path.Combine(layout, "runtime", "node.exe");
            if (o.DataDir == null) o.DataDir = Path.Combine(env("ProgramData") ?? @"C:\ProgramData", "GOLD FLOW Server");
            if (o.ErpDir == null) o.ErpDir = DefaultErpDir(env);
            if (Inside(o.ErpDir, o.ProgramDir) || Inside(o.ErpDir, o.DataDir) || Inside(o.DataDir, o.ErpDir)) throw new ArgumentException("the ERP folder " + o.ErpDir + " must be its own root, apart from the program folder and the main data folder");
            if (Inside(o.DataDir, o.ProgramDir)) throw new ArgumentException("the data folder " + o.DataDir + " is inside the program folder " + o.ProgramDir + ": nothing is written there");
            return o;
        }
    }
}
