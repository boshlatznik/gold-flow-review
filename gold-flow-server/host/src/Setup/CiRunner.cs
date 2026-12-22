using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Setup
{
    /// <summary>What the CI runner role needs from this computer (read by the setup; fakes in the tests).</summary>
    public sealed class CiFacts
    {
        /// <summary>the Windows build number (WSL2 needs 19041: Windows 10 2004, Windows 11, Server 2022)</summary>
        public int Build;
        public long RamBytes;
        /// <summary>%SystemRoot%\System32\wsl.exe is there (WSL itself may still need installing: install.ps1 does that, then a restart)</summary>
        public bool WslExe;
    }

    /// <summary>Runs the role's PowerShell scripts (the real one starts powershell.exe; the tests use a stand-in).</summary>
    public interface ICiMachine
    {
        /// <summary>runs one script file with its arguments, the secret as the first line of stdin (or none); the exit code</summary>
        int Run(string script, IList<string> args, string stdinLine, Action<string> line);
    }

    /// <summary>
    /// The role "מריץ בדיקות (CI)" (the owner 14.12.2026, after the GitHub Actions budget ran out: "תבנה תוכנית בדיקות ב gold server"; plan
    /// approved on its card 09:09 UTC). GitHub's own runner, in a WSL2 Ubuntu of its own, runs the repository's secretless Linux jobs
    /// (scripts/ci-runner-routing.mjs decides which; the repository variable CI_RUNS_ON sends them here). Only Gold Letter's own servers
    /// offer it (the site's profiles gold-server and main-server, roles.json "vendorOnly"): a customer's plant never runs our CI.
    ///   • install.ps1 (from the setup, as administrator): WSL, a local account gf-ci that is not an administrator, the distro GoldFlowCI
    ///     as gf-ci, provision.sh as root in it (runners with no sudo; no Windows drives; no Windows programs; the plant's network closed,
    ///     Internet only), memory and processors capped, and the task "GOLD FLOW CI runner" at startup with below-normal priority.
    ///   • remove.ps1 (the role unticked): the task, the distro, the account and %ProgramData%\GoldFlowCI.
    ///   • the registration token (one hour, from the repository's "new runner" page) goes to the script on stdin only: never into a
    ///     file of this program, a log, the command line or config.
    ///   • the state (hello "ci-runner", the self-test): the heartbeat lines gf-ci-run writes to logs\runner.log every 5 minutes.
    /// Its own root, %ProgramData%\GoldFlowCI, apart from GOLD FLOW Server's: gf-ci never gets a right under the server's folders.
    /// </summary>
    public static class CiRunner
    {
        public const string Role = "ci";
        /// <summary>the module id the host reports in hello (src/lib/mes/rules/gold-server.ts SERVER_MODULES "ci-runner")</summary>
        public const string Module = "ci-runner";
        public const string RepoUrl = "https://github.com/boshlatznik/GOLD_MES";
        /// <summary>the label the workflows ask for (CI_RUNS_ON = ["self-hosted","gold-ci"])</summary>
        public const string Labels = "gold-ci";
        /// <summary>the page where the owner takes a registration token (valid one hour)</summary>
        public const string NewRunnerUrl = RepoUrl + "/settings/actions/runners/new?arch=x64&os=linux";
        public const int Runners = 2;
        public const int MinBuild = 19041;
        public const int MinRamGb = 8;
        public const int MinFreeGb = 40;
        /// <summary>a heartbeat older than this (written every 5 minutes) = stopped</summary>
        public const int StaleMinutes = 12;
        public const string TaskName = "GOLD FLOW CI runner";

        public static readonly string[] Scripts = { "install.ps1", "remove.ps1", "provision.sh", "versions.json" };

        public static string DefaultRoot
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "GoldFlowCI"); }
        }

        public static string LogFile(string root) { return Path.Combine(root, "logs", "runner.log"); }

        public static bool On(IEnumerable<string> roles, string kind)
        {
            return kind == "plant" && RolePlan.Modules(roles, kind).Contains(Module);
        }

        /// <summary>a runner registration token as GitHub shows it (letters and digits)</summary>
        public static bool ValidToken(string t)
        {
            return t != null && Regex.IsMatch(t, "^[A-Za-z0-9]{20,100}$");
        }

        /// <summary>set up here before (a re-run of the setup may keep it without a new token)</summary>
        public static bool Installed(string root)
        {
            return File.Exists(LogFile(root)) || (Directory.Exists(Path.Combine(root, "distro")) && Directory.EnumerateFileSystemEntries(Path.Combine(root, "distro")).Any());
        }

        /// <summary>the distro's memory cap: a quarter of the computer's memory, 4 to 8 GB, so the plant's own work always comes first</summary>
        public static int MemoryGb(long ramBytes)
        {
            var q = (int)(ramBytes / MachineFacts.Gb / 4);
            return Math.Max(4, Math.Min(8, q));
        }

        /// <summary>the runner's name on GitHub: this computer's name, letters, digits, dot, dash and underscore only</summary>
        public static string RunnerName(string machine)
        {
            var n = Regex.Replace(machine ?? "", "[^A-Za-z0-9_.-]", "");
            if (n.Length == 0) n = "gold-flow";
            return n.Length > 36 ? n.Substring(0, 36) : n;
        }

        /// <summary>The text keys of what this computer lacks for the role (empty = it can be ticked).</summary>
        public static List<string> Unmet(CiFacts f, IEnumerable<DriveFact> drives)
        {
            var why = new List<string>();
            if (f == null) { why.Add("req.ciWindows"); return why; }
            // the build decides; a missing wsl.exe on a new enough Windows is turned on by install.ps1 (the WSL features, then a restart)
            if (f.Build < MinBuild) why.Add("req.ciWindows");
            if (f.RamBytes < MinRamGb * MachineFacts.Gb) why.Add("req.ciRam");
            if (!(drives ?? Enumerable.Empty<DriveFact>()).Any(d => d.Fixed && d.System && d.FreeBytes >= MinFreeGb * MachineFacts.Gb)) why.Add("req.ciDisk");
            return why;
        }

        /// <summary>the role's problems with a choice: a token is needed the first time; a token typed must look like one</summary>
        public static string Check(bool on, string token, bool installed)
        {
            if (!string.IsNullOrEmpty(token) && !ValidToken(token)) return "ci.tokenFormat";
            if (on && string.IsNullOrEmpty(token) && !installed) return "ci.token";
            return null;
        }

        /// <summary>the scripts, from inside the exe, into the role's root (written fresh at every apply)</summary>
        public static void WriteScripts(string root)
        {
            Directory.CreateDirectory(root);
            foreach (var name in Scripts) File.WriteAllText(Path.Combine(root, name), Catalog.Resource("ci-runner/" + name), ConfigFile.Utf8NoBom);
        }

        /// <summary>
        /// The role on (with a token: set up, or set up again) or off (removed when it was here). Text keys of what was done; a failure is
        /// said and the rest of the setup goes on. The token is cleared by the caller right after.
        /// </summary>
        public static List<string> Apply(bool on, string token, string root, string machine, int memoryGb, ICiMachine m, Action<string> line)
        {
            var done = new List<string>();
            if (on)
            {
                if (string.IsNullOrEmpty(token)) { if (Installed(root)) done.Add("ci.kept"); return done; }
                WriteScripts(root);
                var args = new List<string> { "-Root", root, "-RepoUrl", RepoUrl, "-Name", RunnerName(machine), "-Labels", Labels, "-Count", Runners.ToString(CultureInfo.InvariantCulture), "-MemoryGb", memoryGb.ToString(CultureInfo.InvariantCulture) };
                var code = m.Run(Path.Combine(root, "install.ps1"), args, token, line);
                done.Add(code == 0 ? "ci.on" : code == 3010 ? "ci.restart" : "ci.failed");
            }
            else if (Installed(root) || Directory.Exists(root))
            {
                WriteScripts(root);
                var code = m.Run(Path.Combine(root, "remove.ps1"), new List<string> { "-Root", root }, null, line);
                done.Add(code == 0 ? "ci.off" : "ci.offFailed");
            }
            return done;
        }

        static readonly Regex Beat = new Regex(@"^gf-ci alive (\d+) (\d+)/(\d+)\s*$");

        /// <summary>
        /// The role's state from the runner log's heartbeat: "needs-setup" (no log), "starting" (log, no heartbeat yet), "running" (every
        /// runner alive, heartbeat fresh), "failed" (some runner stopped), "stopped" (none alive, or the heartbeat older than 12 minutes).
        /// </summary>
        public static string State(string logText, DateTimeOffset now)
        {
            if (logText == null) return "needs-setup";
            Match last = null;
            foreach (var l in logText.Split('\n'))
            {
                var mt = Beat.Match(l.TrimEnd('\r'));
                if (mt.Success) last = mt;
            }
            if (last == null) return "starting";
            var at = DateTimeOffset.FromUnixTimeSeconds(long.Parse(last.Groups[1].Value, CultureInfo.InvariantCulture));
            var alive = int.Parse(last.Groups[2].Value, CultureInfo.InvariantCulture);
            var of = int.Parse(last.Groups[3].Value, CultureInfo.InvariantCulture);
            if (now - at > TimeSpan.FromMinutes(StaleMinutes) || alive == 0) return "stopped";
            return alive < of ? "failed" : "running";
        }

        public static string SetupLogFile(string root) { return Path.Combine(root, "logs", "setup.log"); }

        static readonly Regex Secretish = new Regex(@"[A-Za-z0-9_\-]{24,}");

        /// <summary>a log line as it may leave the computer: anything long enough to be a token or a key becomes ***, at most 200 characters</summary>
        public static string Redact(string line)
        {
            var t = Secretish.Replace(line ?? "", "***").Trim();
            return t.Length > 200 ? t.Substring(0, 200) : t;
        }

        /// <summary>
        /// The last lines of install.ps1's own log (logs\setup.log), redacted, for the hello while the runner is not running (16.12: the
        /// role was on, the runner never came up, and only someone on the computer could read why). Empty when there is no log.
        /// </summary>
        public static List<string> SetupTail(string root, int lines = 12)
        {
            var p = SetupLogFile(root);
            try
            {
                if (!File.Exists(p)) return new List<string>();
                string text;
                using (var s = new FileStream(p, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    var take = (int)Math.Min(s.Length, 16 * 1024);
                    s.Seek(-take, SeekOrigin.End);
                    var b = new byte[take];
                    var n = 0;
                    while (n < take) { var r = s.Read(b, n, take - n); if (r <= 0) break; n += r; }
                    text = Encoding.UTF8.GetString(b, 0, n);
                }
                var all = text.Replace("\r", "").Split('\n').Where(l => l.Trim().Length > 0).ToList();
                return all.Skip(Math.Max(0, all.Count - lines)).Select(Redact).ToList();
            }
            catch (IOException) { return new List<string>(); }
            catch (UnauthorizedAccessException) { return new List<string>(); }
        }

        /// <summary>the last 64 KB of the runner log, or null when there is none (shared read: the task keeps it open)</summary>
        public static string ReadLogTail(string root)
        {
            var p = LogFile(root);
            try
            {
                if (!File.Exists(p)) return null;
                using (var s = new FileStream(p, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    var take = (int)Math.Min(s.Length, 64 * 1024);
                    s.Seek(-take, SeekOrigin.End);
                    var b = new byte[take];
                    var n = 0;
                    while (n < take) { var r = s.Read(b, n, take - n); if (r <= 0) break; n += r; }
                    return Encoding.UTF8.GetString(b, 0, n);
                }
            }
            catch (IOException) { return ""; }
            catch (UnauthorizedAccessException) { return ""; }
        }

        /// <summary>
        /// The real Windows build. Environment.OSVersion is NOT it: a .NET Framework exe with no supportedOS manifest is told 6.2.9200
        /// (Windows 8) on every later Windows, so GOLD SERVER (Server 2022, build 20348) read as too old for WSL2 (15.12). The registry's
        /// CurrentBuildNumber is the build itself; OSVersion only when the registry can't be read.
        /// </summary>
        public static int WindowsBuild()
        {
            string reg = null;
            try
            {
                using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                    reg = k != null ? k.GetValue("CurrentBuildNumber") as string : null;
            }
            catch (Exception) { }
            int os = 0;
            try { os = Environment.OSVersion.Version.Build; } catch (Exception) { }
            return BuildFrom(reg, os);
        }

        /// <summary>The registry's build number when it is one, else the fallback</summary>
        public static int BuildFrom(string registry, int fallback)
        {
            int b;
            return int.TryParse((registry ?? "").Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out b) && b > 0 ? b : fallback;
        }

        public static CiFacts Read()
        {
            var f = new CiFacts();
            f.Build = WindowsBuild();
            try { f.RamBytes = (long)new Microsoft.VisualBasic.Devices.ComputerInfo().TotalPhysicalMemory; } catch (Exception) { }
            try { f.WslExe = File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "wsl.exe")); } catch (Exception) { }
            return f;
        }
    }

    /// <summary>powershell.exe -File, as the setup's own (elevated) user; stdout and stderr line by line to the setup's progress</summary>
    public sealed class WindowsCiMachine : ICiMachine
    {
        public int Run(string script, IList<string> args, string stdinLine, Action<string> line)
        {
            var ps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
            var b = new StringBuilder("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ").Append(Quote(script));
            foreach (var a in args) b.Append(' ').Append(Quote(a));
            var psi = new ProcessStartInfo(ps, b.ToString())
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            using (var p = Process.Start(psi))
            {
                p.OutputDataReceived += (s, e) => { if (e.Data != null) line(e.Data); };
                p.ErrorDataReceived += (s, e) => { if (e.Data != null) line(e.Data); };
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                if (stdinLine != null) p.StandardInput.WriteLine(stdinLine);
                p.StandardInput.Close();
                // the distro and the runners take a while: up to an hour on a slow line
                if (!p.WaitForExit(60 * 60 * 1000)) { try { p.Kill(); } catch (Exception) { } return -1; }
                p.WaitForExit();
                return p.ExitCode;
            }
        }

        static string Quote(string a)
        {
            if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
            return "\"" + a.Replace("\"", "\\\"") + "\"";
        }
    }
}
