using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldFlow.Server.Setup
{
    /// <summary>Host 1.2.3 on this computer: its scheduled task and its processes. Real on Windows (schtasks, WMI), fake in the tests.</summary>
    public interface IOldHost
    {
        bool TaskExists();
        void Disable();
        void Enable();
        void EndTask();
        void Run();
        /// <summary>stop every node.exe that runs from %ProgramData%\GoldFlowHost; how many</summary>
        int KillProcesses();
    }

    /// <summary>A secret on disk, readable by the service: DPAPI on Windows, a stand-in in the tests.</summary>
    public interface ISecretBox
    {
        byte[] Protect(byte[] plain);
        byte[] Unprotect(byte[] sealedBytes);
    }

    /// <summary>
    /// DPAPI, machine scope, with this program's own entropy, in a file whose folder DACL is SYSTEM, Administrators and LocalService only.
    /// Machine scope because the elevated cutover writes it and the service (LocalService) reads it; the folder DACL keeps every other
    /// account out. (Spec §3 wanted the service account's own scope; with LocalService and an elevated writer this is the closest.)
    /// </summary>
    public sealed class DpapiBox : ISecretBox
    {
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("GOLD FLOW Server/module secret/1");
        public byte[] Protect(byte[] plain) { return ProtectedData.Protect(plain, Entropy, DataProtectionScope.LocalMachine); }
        public byte[] Unprotect(byte[] sealedBytes) { return ProtectedData.Unprotect(sealedBytes, Entropy, DataProtectionScope.LocalMachine); }
    }

    /// <summary>The real 1.2.3: the task "GOLD FLOW Host" (SYSTEM) through schtasks.exe, and its node.exe processes through WMI.</summary>
    public sealed class WindowsOldHost : IOldHost
    {
        public const string TaskName = "GOLD FLOW Host";

        static int Schtasks(string args)
        {
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "schtasks.exe"), args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            using (var p = Process.Start(psi))
            {
                p.StandardOutput.ReadToEnd();
                p.StandardError.ReadToEnd();
                p.WaitForExit(30000);
                return p.ExitCode;
            }
        }

        public bool TaskExists() { return Schtasks("/Query /TN \"" + TaskName + "\"") == 0; }
        public void Disable() { Must(Schtasks("/Change /TN \"" + TaskName + "\" /DISABLE"), "disable"); }
        public void Enable() { Must(Schtasks("/Change /TN \"" + TaskName + "\" /ENABLE"), "enable"); }
        public void EndTask() { Schtasks("/End /TN \"" + TaskName + "\""); }
        public void Run() { Schtasks("/Run /TN \"" + TaskName + "\""); }

        static void Must(int code, string what)
        {
            if (code != 0) throw new InvalidOperationException("schtasks could not " + what + " the task \"" + TaskName + "\" (exit " + code + ")");
        }

        public int KillProcesses()
        {
            var n = 0;
            using (var q = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine, ExecutablePath FROM Win32_Process WHERE Name = 'node.exe'"))
                foreach (System.Management.ManagementObject p in q.Get())
                {
                    var line = (p["CommandLine"] as string ?? "") + " " + (p["ExecutablePath"] as string ?? "");
                    if (line.IndexOf("\\GoldFlowHost\\", StringComparison.OrdinalIgnoreCase) < 0) continue;
                    try
                    {
                        using (var proc = Process.GetProcessById(Convert.ToInt32(p["ProcessId"])))
                        {
                            proc.Kill();
                            proc.WaitForExit(10000);
                            n++;
                        }
                    }
                    catch (Exception) { }
                }
            return n;
        }
    }

    /// <summary>
    /// The WhatsApp cutover from host 1.2.3 (docs/specs/gold-flow-server.md §10, GOLD-SERVER step 3). Two processes must never hold the
    /// same linked-device session, so the order is fixed:
    ///   1. checks that change nothing: the WhatsApp role is ticked, 1.2.3's config has a worker key (gfw_…), the person confirmed on the
    ///      site that the primary (bot-box) worked in the last 5 minutes;
    ///   2. 1.2.3 stops: its task disabled and ended, its node.exe processes killed;
    ///   3. its session folder is COPIED (never moved) into %ProgramData%\GOLD FLOW Server\whatsapp\auth; the key goes into
    ///      secrets\whatsapp.bin (DPAPI); the module is set live with the same worker id; the service restarts;
    ///   4. "connected" within 2 minutes, or the undo runs by itself: the module back to watch, 1.2.3's task enabled and started. The old
    ///      folder was never touched, so the old link still works. No new QR scan in the normal case.
    /// The dry run (connect: false) does all of it but the WhatsApp connection, and expects "dry-run" instead of "connected".
    /// </summary>
    public sealed class Cutover
    {
        public static readonly Regex WorkerKey = new Regex("^gfw_[0-9a-f]{48}$");
        public static readonly TimeSpan Wait = TimeSpan.FromMinutes(2);

        readonly HostOptions o;
        readonly IOldHost old;
        readonly ISecretBox box;
        readonly Action restartService;
        readonly Func<string> moduleState;
        readonly Action<string> say;
        public string OldRoot = Path.Combine(Environment.GetEnvironmentVariable("ProgramData") ?? @"C:\ProgramData", "GoldFlowHost");
        public Func<TimeSpan, bool> Sleep = t => { System.Threading.Thread.Sleep(t); return true; };

        public Cutover(HostOptions o, IOldHost old, ISecretBox box, Action restartService, Func<string> moduleState, Action<string> say)
        {
            this.o = o;
            this.old = old;
            this.box = box;
            this.restartService = restartService;
            this.moduleState = moduleState;
            this.say = say;
        }

        public string SecretFile { get { return Path.Combine(o.DataDir, "secrets", "whatsapp.bin"); } }
        public string NewAuth { get { return Path.Combine(o.DataDir, "whatsapp", "auth"); } }
        public string OldAuth { get { return Path.Combine(OldRoot, "data", "whatsapp", "auth"); } }
        public string OldConfig { get { return Path.Combine(OldRoot, "data", "config.json"); } }

        /// <summary>The checks that change nothing. A text key (T.S) when the cutover may not start, else null; the old key and worker id out.</summary>
        public string Check(bool confirmedPrimary, out string key, out string workerId)
        {
            key = null;
            workerId = null;
            var core = ReadCore();
            if (core == null || !Json.Strings(core, "modules").Contains("whatsapp")) return "cut.noRole";
            if (!confirmedPrimary) return "cut.confirm";
            if (!File.Exists(OldConfig)) return "cut.noOld";
            Dictionary<string, object> cfg;
            try { cfg = Json.ParseObject(ConfigFile.Read(OldConfig)); }
            catch (Exception) { return "cut.oldBroken"; }
            var wa = Json.Obj(Json.Obj(cfg, "modules"), "whatsapp");
            key = Json.Str(wa, "token");
            workerId = Json.Str(wa, "workerId") ?? "gold-server";
            if (key == null || !WorkerKey.IsMatch(key)) return "cut.noKey";
            if (!Regex.IsMatch(workerId, "^[a-z0-9][a-z0-9-]{0,39}$")) return "cut.oldBroken";
            if (!old.TaskExists()) return "cut.noTask";
            return null;
        }

        Dictionary<string, object> ReadCore()
        {
            try { return Json.ParseObject(ConfigFile.Read(SetupRun.CoreFile(o))); }
            catch (Exception) { return null; }
        }

        /// <summary>core.json's settings.whatsapp, the rest of the file as it is</summary>
        public void SetModule(string mode, string workerId, bool connect)
        {
            var core = ReadCore() ?? new Dictionary<string, object>();
            var settings = Json.Obj(core, "settings");
            if (settings == null) core["settings"] = settings = new Dictionary<string, object>();
            settings["whatsapp"] = new Dictionary<string, object> { { "mode", mode }, { "workerId", workerId ?? "gold-server" }, { "connect", connect } };
            ConfigFile.Write(SetupRun.CoreFile(o), Json.Write(core) + "\n");
        }

        /// <summary>the worker key and the site, for the host to hand to the module (null when there is none)</summary>
        public static string LoadSecret(HostOptions o, ISecretBox box)
        {
            var f = Path.Combine(o.DataDir, "secrets", "whatsapp.bin");
            if (!File.Exists(f)) return null;
            return Encoding.UTF8.GetString(box.Unprotect(File.ReadAllBytes(f)));
        }

        static void CopyTree(string from, string to)
        {
            Directory.CreateDirectory(to);
            foreach (var f in Directory.GetFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)), true);
            foreach (var d in Directory.GetDirectories(from)) CopyTree(d, Path.Combine(to, Path.GetFileName(d)));
        }

        /// <summary>The cutover. true = live (or the dry run reached its end); false = it did not start, or it was undone.</summary>
        public bool Run(bool confirmedPrimary, bool dryRun, TimeSpan wait)
        {
            string key, workerId;
            var problem = Check(confirmedPrimary, out key, out workerId);
            if (problem != null)
            {
                say(T.S(problem));
                return false;
            }
            say(T.S("cut.stopOld"));
            old.Disable();
            old.EndTask();
            var killed = old.KillProcesses();
            say(T.S("cut.stopped", killed));
            try
            {
                if (Directory.Exists(OldAuth))
                {
                    if (Directory.Exists(NewAuth)) Directory.Delete(NewAuth, true);
                    CopyTree(OldAuth, NewAuth);
                    say(T.S("cut.copied"));
                }
                else say(T.S("cut.noAuth"));
                Directory.CreateDirectory(Path.GetDirectoryName(SecretFile));
                var secret = "{\"key\":" + Json.Quote(key) + ",\"site\":" + Json.Quote(Json.Str(SetupRun.SavedServer(o), "site")) + "}";
                if (ConfigFile.ForbiddenRoot != null && HostOptions.Inside(SecretFile, ConfigFile.ForbiddenRoot)) throw new InvalidOperationException("the secret may not go under the program folder");
                File.WriteAllBytes(SecretFile, box.Protect(Encoding.UTF8.GetBytes(secret)));
                SetModule("live", workerId, !dryRun);
                restartService();
            }
            catch (Exception e)
            {
                Undo(T.S("cut.failed", e.Message));
                return false;
            }
            var want = dryRun ? "dry-run" : "connected";
            say(T.S("cut.waiting", want, (int)wait.TotalSeconds));
            var until = DateTime.UtcNow + wait;
            string last = null;
            while (DateTime.UtcNow < until)
            {
                last = moduleState();
                if (last == want)
                {
                    say(T.S(dryRun ? "cut.dryOk" : "cut.ok"));
                    return true;
                }
                Sleep(TimeSpan.FromSeconds(2));
            }
            Undo(T.S("cut.notConnected", last ?? "—"));
            return false;
        }

        /// <summary>The module back to watch, then 1.2.3 back on. The old folder was never touched, so its link still works.</summary>
        public void Undo(string why)
        {
            if (why != null) say(why);
            var core = ReadCore();
            var wa = Json.Obj(Json.Obj(core, "settings"), "whatsapp");
            SetModule("watch", Json.Str(wa, "workerId"), true);
            try { restartService(); } catch (Exception e) { say(e.Message); }
            if (old.TaskExists())
            {
                old.Enable();
                old.Run();
            }
            say(T.S("cut.undone"));
        }

        /// <summary>The module's state as the service reports it over the pipe, or null.</summary>
        public static string StateOverPipe(HostOptions o)
        {
            try
            {
                var core = Json.Obj(Json.ParseObject(StatusPipe.Query(o.PipeName, "state", 3000)), "core");
                return Json.Str(Json.Obj(Json.Obj(core, "modules"), "whatsapp"), "state");
            }
            catch (Exception) { return null; }
        }
    }
}
