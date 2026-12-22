using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;

namespace GoldFlow.Server.Update
{
    /// <summary>What the host updater did on one run, for the log, the hello and the tests.</summary>
    public sealed class HostUpdateResult
    {
        /// <summary>
        /// up-to-date | waiting (the core release is still on trial) | not-classic (the MSIX package) | no-package (a release from before
        /// 0.24.0) | no-source | installing (the installer was started) | good | rolled-back | failed | held (this version failed before)
        /// </summary>
        public string State;
        public string Target;
        public string Why;
    }

    /// <summary>Where the host updater reads and writes, and what it may do. Windows' own in the service; fakes in the tests.</summary>
    public sealed class HostUpdateEnv
    {
        /// <summary>%ProgramData%\GOLD FLOW Server (versions\, config\current.json): read only here, and re-verified by signature</summary>
        public string DataDir;
        /// <summary>%ProgramFiles%\GOLD FLOW Server: the running install (its files are copied once, to go back to)</summary>
        public string ProgramDir;
        /// <summary>%ProgramFiles%\GOLD FLOW Server Updates: administrators and SYSTEM only (inherited from Program Files)</summary>
        public string UpdatesDir;
        public string HostVersion;
        /// <summary>false for the MSIX package: Windows updates it, not this</summary>
        public bool Classic;
        public IList<byte[]> Trusted;
        public Func<Uri, byte[]> Download;
        /// <summary>start install.ps1 -NoLaunch of this folder, detached (it stops the service, replaces the files, starts it again)</summary>
        public Action<string> RunInstaller;
        /// <summary>"running", "stopped" or null when there is no service</summary>
        public Func<string> ServiceState;
        public Func<DateTimeOffset> Now = () => DateTimeOffset.Now;
    }

    /// <summary>
    /// The host's own update (0.24.0, the owner 15.12: "למה אי אפשר לבצע עדכונים אוטומטיים"). The signed manifest has always updated the Node core
    /// by itself (UpdateStore); the exe, the service and the Hashavshevet writer came only with a reinstall. Now each release also names its
    /// classic install package (GoldFlowServer-classic.zip) by sha256 and size inside the signed manifest, and a scheduled task as SYSTEM
    /// ("GOLD FLOW Server updater", at start and every 30 minutes, installed by install.ps1) runs "GoldFlowServer.exe host-update":
    ///   • Only after the core release passed its health gate (current.json state "good"), only to a newer version, only a classic install.
    ///     So the ring rule holds for the host too: GOLD-SERVER first, the other servers 24 hours later.
    ///   • The manifest in versions\&lt;v&gt; is verified again with the compiled key (the service's folder is never trusted by itself).
    ///   • The zip comes from the release store (Release.CheckSource) and must match the manifest's sha256 and size before it is written,
    ///     into a folder only administrators and SYSTEM can write, and only then run.
    ///   • Before the first install the running files are copied there too. If the new host's service is not running within 10 minutes,
    ///     the copy before is installed again and that version is held (not tried again). An install that did not take is tried 3 times.
    /// </summary>
    public sealed class HostUpdater
    {
        public static readonly TimeSpan Settle = TimeSpan.FromMinutes(10);
        public const int MaxAttempts = 3;
        public const string TaskName = "GOLD FLOW Server updater";
        public const string StateFileName = "host-update.json";

        readonly HostUpdateEnv env;

        public HostUpdater(HostUpdateEnv env) { this.env = env; }

        public string StateFile { get { return Path.Combine(env.UpdatesDir, StateFileName); } }

        public Dictionary<string, object> State()
        {
            try { return File.Exists(StateFile) ? Json.ParseObject(File.ReadAllText(StateFile)) : null; }
            catch (Exception) { return null; }
        }

        void Save(string state, string target, string from, int attempts, string why)
        {
            Directory.CreateDirectory(env.UpdatesDir);
            File.WriteAllText(StateFile, "{\n  \"state\": " + Json.Quote(state) + ",\n  \"target\": " + Json.Quote(target) + ",\n  \"from\": " + Json.Quote(from) +
                ",\n  \"attempts\": " + attempts.ToString(CultureInfo.InvariantCulture) + ",\n  \"at\": " + Json.Quote(env.Now().ToString("o", CultureInfo.InvariantCulture)) +
                ",\n  \"why\": " + Json.Quote(why) + "\n}\n", ConfigFile.Utf8NoBom);
        }

        static HostUpdateResult R(string state, string target = null, string why = null) { return new HostUpdateResult { State = state, Target = target, Why = why }; }

        public HostUpdateResult Run()
        {
            if (!env.Classic) return R("not-classic", null, "the MSIX package is updated by Windows");
            var st = State();
            var stState = st != null ? Json.Str(st, "state") : null;
            var stTarget = st != null ? Json.Str(st, "target") : null;
            var stFrom = st != null ? Json.Str(st, "from") : null;
            object att;
            var attempts = st != null && st.TryGetValue("attempts", out att) && att is double ? (int)(double)att : 0;
            DateTimeOffset at;
            var since = st != null && DateTimeOffset.TryParse(Json.Str(st, "at"), CultureInfo.InvariantCulture, DateTimeStyles.None, out at) ? env.Now() - at : TimeSpan.MaxValue;

            // 1. an install started on an earlier run: did it take?
            if (stState == "installing" && stTarget != null)
            {
                var running = env.ServiceState() == "running";
                if (env.HostVersion == stTarget && running)
                {
                    Save("good", stTarget, stFrom, attempts, null);
                    Prune(stTarget, stFrom);
                    return R("good", stTarget);
                }
                if (since < Settle) return R("installing", stTarget);
                if (env.HostVersion == stTarget)
                {
                    // the new host is in place but its service does not run: back to the copy before, and this version is held
                    var back = stFrom != null ? Path.Combine(env.UpdatesDir, stFrom) : null;
                    if (back != null && File.Exists(Path.Combine(back, "install.ps1")))
                    {
                        Save("rolled-back", stTarget, stFrom, attempts, "the service did not run on " + stTarget + "; " + stFrom + " installed again");
                        env.RunInstaller(back);
                        return R("rolled-back", stTarget, "the service did not run");
                    }
                    Save("failed", stTarget, stFrom, MaxAttempts, "the service did not run on " + stTarget + " and there is no copy to go back to");
                    return R("failed", stTarget, "the service did not run, no copy to go back to");
                }
                // the files were not replaced (install.ps1 stopped): tried again below, up to MaxAttempts
                Save("failed", stTarget, stFrom, attempts, "the install did not replace the program (see install.log)");
                stState = "failed";
            }

            // 2. what the core runs, once it passed its health gate
            var cur = ReadCurrent();
            var v = cur != null ? Json.Str(cur, "version") : null;
            if (v == null || !Release.VersionRe.IsMatch(v) || Release.Compare(v, env.HostVersion) <= 0) return R("up-to-date");
            if (Json.Str(cur, "state") != "good") return R("waiting", v, "release " + v + " is still on trial");
            if (stTarget == v && (stState == "rolled-back" || (stState == "failed" && attempts >= MaxAttempts))) return R("held", v, Json.Str(st, "why"));

            // 3. the package, by the signed manifest
            var dir = Path.Combine(env.DataDir, "versions", v);
            ReleaseManifest m;
            try { m = Release.Verify(File.ReadAllBytes(Path.Combine(dir, "manifest.json")), File.ReadAllText(Path.Combine(dir, "manifest.sig")), env.Trusted); }
            catch (Exception e) { return R("failed", v, "the manifest does not verify: " + e.Message); }
            if (m.Version != v) return R("failed", v, "the folder " + v + " holds release " + m.Version);
            var pkg = m.Package("classic");
            if (pkg == null) return R("no-package", v, "release " + v + " names no classic package");
            var src = SourceUrl(v);
            if (src == null) return R("no-source", v, "no release store address for " + v + " yet (the service writes it at the next check)");
            byte[] bytes;
            try { bytes = env.Download(new Uri(new Uri(src), pkg.Name)); }
            catch (Exception e) { return R("failed", v, "download: " + e.Message); }
            var problem = Release.CheckPackage(pkg, bytes);
            if (problem != null)
            {
                Save("failed", v, env.HostVersion, stTarget == v ? attempts + 1 : 1, problem);
                return R("failed", v, problem);
            }

            // 4. a copy of what runs now, to go back to; the new one unpacked beside it; then the installer
            Directory.CreateDirectory(env.UpdatesDir);
            KeepCurrent();
            var target = Path.Combine(env.UpdatesDir, v);
            if (Directory.Exists(target)) Directory.Delete(target, true);
            var zipPath = target + ".zip";
            File.WriteAllBytes(zipPath, bytes);
            try { ZipFile.ExtractToDirectory(zipPath, target); }
            finally { File.Delete(zipPath); }
            foreach (var f in new[] { "install.ps1", "GoldFlowServer.exe" })
                if (!File.Exists(Path.Combine(target, f))) return R("failed", v, "the package has no " + f);
            Save("installing", v, env.HostVersion, stTarget == v ? attempts + 1 : 1, null);
            env.RunInstaller(target);
            return R("installing", v);
        }

        Dictionary<string, object> ReadCurrent()
        {
            try { return Json.ParseObject(File.ReadAllText(Path.Combine(env.DataDir, "config", "current.json"))); }
            catch (Exception) { return null; }
        }

        /// <summary>the release store address the service saved for this version (versions\&lt;v&gt;\source.url), when it is the store's</summary>
        string SourceUrl(string v)
        {
            try
            {
                var u = File.ReadAllText(Path.Combine(env.DataDir, "versions", v, SourceFile)).Trim();
                return Release.CheckSource(u) == null ? u : null;
            }
            catch (Exception) { return null; }
        }

        public const string SourceFile = "source.url";

        /// <summary>The service saves where a release came from, so the updater (SYSTEM, no token) can fetch the package beside it.</summary>
        public static void SaveSource(string dataDir, string version, string manifestUrl)
        {
            if (Release.CheckSource(manifestUrl) != null || version == null || !Release.VersionRe.IsMatch(version)) return;
            var dir = Path.Combine(dataDir, "versions", version);
            if (!Directory.Exists(dir)) return;
            var path = Path.Combine(dir, SourceFile);
            if (File.Exists(path) && File.ReadAllText(path).Trim() == manifestUrl) return;
            File.WriteAllText(path, manifestUrl + "\n", ConfigFile.Utf8NoBom);
        }

        /// <summary>the running install's files, once, under UpdatesDir\&lt;host version&gt; (only when it has its install.ps1, since 0.24.0)</summary>
        void KeepCurrent()
        {
            var keep = Path.Combine(env.UpdatesDir, env.HostVersion);
            if (Directory.Exists(keep) || !File.Exists(Path.Combine(env.ProgramDir, "install.ps1"))) return;
            var part = keep + ".part";
            if (Directory.Exists(part)) Directory.Delete(part, true);
            Copy(env.ProgramDir, part);
            Directory.Move(part, keep);
        }

        static void Copy(string from, string to)
        {
            Directory.CreateDirectory(to);
            foreach (var f in Directory.GetFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)));
            foreach (var d in Directory.GetDirectories(from)) Copy(d, Path.Combine(to, Path.GetFileName(d)));
        }

        /// <summary>keep the version now installed and the one before; other version folders go</summary>
        void Prune(string keepA, string keepB)
        {
            foreach (var d in Directory.GetDirectories(env.UpdatesDir))
            {
                var name = Path.GetFileName(d);
                var v = name.EndsWith(".part", StringComparison.Ordinal) ? name.Substring(0, name.Length - 5) : name;
                if (!Release.VersionRe.IsMatch(v) || name == keepA || name == keepB) continue;
                try { Directory.Delete(d, true); } catch (Exception) { }
            }
        }

        /// <summary>the hello's part: {"state":…,"target":…} from the updater's file, or null when it never ran (read only, by the service)</summary>
        public static string HelloPart(string updatesDir)
        {
            try
            {
                var p = Path.Combine(updatesDir, StateFileName);
                if (!File.Exists(p)) return null;
                var o = Json.ParseObject(File.ReadAllText(p));
                var s = Json.Str(o, "state");
                var t = Json.Str(o, "target");
                if (s == null || !new[] { "installing", "good", "rolled-back", "failed" }.Contains(s)) return null;
                return "{\"state\":" + Json.Quote(s) + ",\"target\":" + Json.Quote(t != null && Release.VersionRe.IsMatch(t) ? t : null) + "}";
            }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// Windows: install.ps1 -NoLaunch of a folder under the updates folder, detached, its output kept beside it in install.log. A short
        /// wait first, so this exe has exited before install.ps1 stops its processes. The only PowerShell the host starts besides the CI role's.
        /// </summary>
        public static void StartInstaller(string dir)
        {
            var script = Path.Combine(dir, "install.ps1");
            var logFile = Path.Combine(dir, "install.log");
            var cmd = "Start-Sleep -Seconds 5; & '" + script.Replace("'", "''") + "' -NoLaunch *> '" + logFile.Replace("'", "''") + "'";
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"" + cmd + "\"")
            { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = dir });
        }

        /// <summary>%ProgramFiles%\GOLD FLOW Server Updates: beside the program folder, so it inherits Program Files' rights (administrators write)</summary>
        public static string UpdatesDirFor(string programDir)
        {
            return Path.Combine(Path.GetDirectoryName(programDir.TrimEnd('\\', '/')) ?? programDir, "GOLD FLOW Server Updates");
        }

        /// <summary>a classic install: the exe under Program Files\GOLD FLOW Server, not the MSIX package's WindowsApps folder</summary>
        public static bool IsClassic(string programDir)
        {
            var p = (programDir ?? "").Replace('/', '\\').TrimEnd('\\');
            return p.IndexOf(@"\WindowsApps\", StringComparison.OrdinalIgnoreCase) < 0 &&
                string.Equals(p.Substring(p.LastIndexOf('\\') + 1), "GOLD FLOW Server", StringComparison.OrdinalIgnoreCase);
        }
    }
}
