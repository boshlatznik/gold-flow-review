using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;

namespace GoldFlow.Server.Update
{
    /// <summary>What the service runs: a verified release, or the package's own bundle.</summary>
    public sealed class ActiveApp
    {
        public string AppDir;
        /// <summary>the release version, or null for the package's own bundle</summary>
        public string Version;
        /// <summary>"good", "trial" (the health gate is open) or null</summary>
        public string State;
        /// <summary>why the release was not used (it did not verify), or null</summary>
        public string Refused;
    }

    /// <summary>
    /// The service's own releases of the Node core, under %ProgramData%\GOLD FLOW Server\versions\&lt;version&gt;\ (manifest.json, manifest.sig,
    /// app\…) with config\current.json saying which one runs. Decided 2.12 (installer/STORE.md): the Store updates the package (the exe and
    /// node.exe); the signed manifest updates only the JS, which lives here because the package folder is read-only. So no junction and
    /// no LocalSystem updater: the service itself stages, checks, switches and rolls back, all in its own data folder.
    ///   • Stage: the manifest's signature, then every file's sha256 and size, into versions\&lt;v&gt;.part\, then one rename.
    ///   • Activate: current.json points at it in state "trial"; the health gate (HealthGate) makes it "good" or rolls back.
    ///   • At every start the active release is checked again (signature and every file). A release that fails is not run: the
    ///     package's own bundle is, and the self-test turns red. A tampered file in ProgramData never runs.
    ///   • Kept: the active version and the one before (instant rollback); older ones are removed (only folders under versions\).
    /// </summary>
    public sealed class UpdateStore
    {
        readonly string root;
        readonly string configDir;
        readonly IList<byte[]> trusted;
        readonly string hostVersion;

        public UpdateStore(string dataDir, IList<byte[]> trusted, string hostVersion)
        {
            root = Path.Combine(dataDir, "versions");
            configDir = Path.Combine(dataDir, "config");
            this.trusted = trusted;
            this.hostVersion = hostVersion;
        }

        public string Root { get { return root; } }
        public string CurrentFile { get { return Path.Combine(configDir, "current.json"); } }
        public string VersionDir(string v) { return Path.Combine(root, v); }

        public Dictionary<string, object> Current()
        {
            try { return Json.ParseObject(ConfigFile.Read(CurrentFile)); }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// Download, check and stage a release; returns its version. fetch(path) gives a file's bytes ("manifest.json", "manifest.sig",
        /// "files/core.mjs", …). Nothing is written outside versions\, and nothing is kept unless every check holds.
        /// </summary>
        public string Stage(Func<string, byte[]> fetch)
        {
            var bytes = fetch("manifest.json");
            var sig = ConfigFile.Utf8NoBom.GetString(fetch("manifest.sig"));
            var m = Release.Verify(bytes, sig, trusted);
            if (Release.Compare(hostVersion, m.MinHost) < 0)
                throw new ReleaseException("release " + m.Version + " needs host " + m.MinHost + " or later; this host is " + hostVersion + " (the Store brings the host)");
            var final = VersionDir(m.Version);
            if (Directory.Exists(final) && Check(m.Version) == null) return m.Version;
            var part = final + ".part";
            if (Directory.Exists(part)) Directory.Delete(part, true);
            Directory.CreateDirectory(Path.Combine(part, "app"));
            try
            {
                foreach (var f in m.Files)
                {
                    var data = fetch("files/" + f.Path);
                    var problem = Release.CheckFile(f, data);
                    if (problem != null) throw new ReleaseException(problem);
                    var target = Path.Combine(part, "app", f.Path.Replace('/', Path.DirectorySeparatorChar));
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    File.WriteAllBytes(target, data);
                }
                File.WriteAllBytes(Path.Combine(part, "manifest.json"), bytes);
                File.WriteAllText(Path.Combine(part, "manifest.sig"), sig.Trim() + "\n", ConfigFile.Utf8NoBom);
                if (Directory.Exists(final)) Directory.Delete(final, true);
                Directory.Move(part, final);
            }
            catch
            {
                try { Directory.Delete(part, true); } catch (Exception) { }
                throw;
            }
            return m.Version;
        }

        /// <summary>null when the staged release verifies (signature, every file, no extra file), else why not</summary>
        public string Check(string version)
        {
            try
            {
                var dir = VersionDir(version);
                var m = Release.Verify(File.ReadAllBytes(Path.Combine(dir, "manifest.json")), File.ReadAllText(Path.Combine(dir, "manifest.sig")), trusted);
                if (m.Version != version) return "the folder " + version + " holds release " + m.Version;
                var app = Path.Combine(dir, "app");
                foreach (var f in m.Files)
                {
                    var p = Path.Combine(app, f.Path.Replace('/', Path.DirectorySeparatorChar));
                    var problem = Release.CheckFile(f, File.Exists(p) ? File.ReadAllBytes(p) : null);
                    if (problem != null) return problem;
                }
                var listed = new HashSet<string>(m.Files.Select(f => f.Path));
                foreach (var p in Directory.GetFiles(app, "*", SearchOption.AllDirectories))
                {
                    var rel = p.Substring(app.Length + 1).Replace(Path.DirectorySeparatorChar, '/');
                    if (!listed.Contains(rel)) return rel + ": a file the manifest does not list";
                }
                return null;
            }
            catch (Exception e)
            {
                return e.Message;
            }
        }

        /// <summary>Run this staged release from the next core start, on trial. The one that ran before becomes "previous".</summary>
        /// <param name="expect">the modules healthy before the switch: the health gate waits for them to be healthy again</param>
        public void Activate(string version, DateTimeOffset now, IEnumerable<string> expect = null)
        {
            var problem = Check(version);
            if (problem != null) throw new ReleaseException("release " + version + " cannot be activated: " + problem);
            var cur = Current();
            var previous = cur != null ? Json.Str(cur, "version") : null;
            if (previous == version) previous = cur != null ? Json.Str(cur, "previous") : null;
            Write(version, previous, "trial", now, null, expect);
            Prune();
        }

        /// <summary>Back to the release before (or the package's own bundle when there is none). Returns the version now active, or null.</summary>
        public string Rollback(string reason, DateTimeOffset now)
        {
            var cur = Current();
            var failed = cur != null ? Json.Str(cur, "version") : null;
            var previous = cur != null ? Json.Str(cur, "previous") : null;
            if (previous != null && Check(previous) == null) Write(previous, null, "good", now, failed + ": " + reason);
            else
            {
                Write(null, null, "good", now, failed + ": " + reason);
                previous = null;
            }
            return previous;
        }

        public void MarkGood(DateTimeOffset now)
        {
            var cur = Current();
            if (cur == null || Json.Str(cur, "state") != "trial") return;
            Write(Json.Str(cur, "version"), Json.Str(cur, "previous"), "good", now, Json.Str(cur, "lastRollback"), Json.Strings(cur, "expect"));
        }

        void Write(string version, string previous, string state, DateTimeOffset now, string lastRollback, IEnumerable<string> expect = null)
        {
            ConfigFile.Write(CurrentFile, "{\n  \"version\": " + Json.Quote(version) + ",\n  \"previous\": " + Json.Quote(previous) +
                ",\n  \"state\": " + Json.Quote(state) + ",\n  \"at\": " + Json.Quote(now.ToString("o", CultureInfo.InvariantCulture)) +
                ",\n  \"expect\": " + Json.Array(expect ?? new string[0]) +
                ",\n  \"lastRollback\": " + Json.Quote(lastRollback) + "\n}\n");
        }

        /// <summary>the modules the health gate waits for, and when the trial began</summary>
        public List<string> Expected() { return Json.Strings(Current(), "expect"); }

        public DateTimeOffset? TrialSince()
        {
            var cur = Current();
            DateTimeOffset at;
            if (cur == null || Json.Str(cur, "state") != "trial" || !DateTimeOffset.TryParse(Json.Str(cur, "at"), CultureInfo.InvariantCulture, DateTimeStyles.None, out at)) return null;
            return at;
        }

        /// <summary>Remove release folders other than the active one and the one before. Only folders under versions\ named x.y.z(.part).</summary>
        public void Prune()
        {
            if (!Directory.Exists(root)) return;
            var cur = Current();
            var keep = new HashSet<string> { cur != null ? Json.Str(cur, "version") : null, cur != null ? Json.Str(cur, "previous") : null };
            foreach (var d in Directory.GetDirectories(root))
            {
                var name = Path.GetFileName(d);
                var v = name.EndsWith(".part", StringComparison.Ordinal) ? name.Substring(0, name.Length - 5) : name;
                if (!Release.VersionRe.IsMatch(v) || keep.Contains(name)) continue;
                try { Directory.Delete(d, true); } catch (Exception) { }
            }
        }

        /// <summary>What the core runs from now: the active release when it verifies, else the package's own bundle.</summary>
        public ActiveApp Resolve(string packagedAppDir)
        {
            var cur = Current();
            var v = cur != null ? Json.Str(cur, "version") : null;
            if (v == null) return new ActiveApp { AppDir = packagedAppDir };
            var problem = Release.VersionRe.IsMatch(v) ? Check(v) : "not a version: " + v;
            if (problem != null) return new ActiveApp { AppDir = packagedAppDir, Refused = "release " + v + " was not run: " + problem };
            // a release older than this host's own bundle is never run (15.12 MAIN SERVER: core 0.22.0 kept running on host 0.24.1, which
            // carries 0.24.1 itself): the newer bundle runs, and the hello reports it, so the site offers nothing older
            if (Release.VersionRe.IsMatch(hostVersion ?? "") && Release.Compare(v, hostVersion) < 0) return new ActiveApp { AppDir = packagedAppDir };
            return new ActiveApp { AppDir = Path.Combine(VersionDir(v), "app"), Version = v, State = Json.Str(cur, "state") };
        }
    }

    /// <summary>
    /// The health gate (§7): a release on trial must have, within 5 minutes, every module that was healthy before report a healthy state
    /// again. If not, the service rolls back by itself. ("A token and hello" join the gate with the site connection module.)
    /// A state is healthy unless it is a failing one or a not-yet one (16.12: the list used to be a closed list of working states, so a
    /// module whose working state was new — print "backup", kiosk "listening", monitor "watching", lumen "standby" — never counted as
    /// healthy again, and MAIN SERVER rolled back every update on the first try, which paused the release for every server).
    /// </summary>
    public static class HealthGate
    {
        public static readonly TimeSpan Window = TimeSpan.FromMinutes(5);
        /// <summary>a module in one of these is not working (restarting = failing at once; the others: the gate waits, then rolls back)</summary>
        public static readonly string[] FailingStates = { "restarting", "failed", "error", "refused", "stopped", "idle" };
        /// <summary>a module in one of these has not finished coming up yet</summary>
        public static readonly string[] NotYetStates = { "starting", "connecting" };

        public static bool IsHealthy(string state) => !string.IsNullOrEmpty(state) && !FailingStates.Contains(state) && !NotYetStates.Contains(state);

        static Dictionary<string, object> Modules(string coreState)
        {
            if (coreState == null) return null;
            try { return Json.Obj(Json.ParseObject(coreState), "modules") ?? new Dictionary<string, object>(); }
            catch (FormatException) { return null; }
        }

        static string StateOf(Dictionary<string, object> mods, string name)
        {
            object v;
            return mods.TryGetValue(name, out v) ? Json.Str(v as Dictionary<string, object>, "state") : null;
        }

        /// <summary>"healthy", "unhealthy" (a module failing) or "waiting", from the core's last state line</summary>
        public static string Judge(string coreState, IEnumerable<string> expected)
        {
            var mods = Modules(coreState);
            if (mods == null) return "waiting";
            var waiting = false;
            foreach (var name in expected)
            {
                var s = StateOf(mods, name);
                if (s == "restarting") return "unhealthy";
                if (!IsHealthy(s)) waiting = true;
            }
            return waiting ? "waiting" : "healthy";
        }

        /// <summary>the expected modules that are not healthy now, as "name=state" (state "none" when it has not reported): the rollback says which</summary>
        public static List<string> NotHealthy(string coreState, IEnumerable<string> expected)
        {
            var mods = Modules(coreState) ?? new Dictionary<string, object>();
            return expected.Where(n => !IsHealthy(StateOf(mods, n))).Select(n => n + "=" + (StateOf(mods, n) ?? "none")).ToList();
        }

        /// <summary>the modules healthy in a state line: the ones the next release must bring back</summary>
        public static List<string> HealthyModules(string coreState)
        {
            var mods = Modules(coreState);
            return mods == null ? new List<string>() : mods.Where(kv => IsHealthy(Json.Str(kv.Value as Dictionary<string, object>, "state"))).Select(kv => kv.Key).ToList();
        }
    }
}
