using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Globalization;
using System.Text;

namespace GoldFlow.Server.Setup
{
    /// <summary>
    /// A role change sent from the site's servers page (the owner 15.12, "כן, לבנות מהאתר": no wizard click, no bot on the computer).
    ///   1. the service (LocalService) gets the command "set-roles" {on, off, ciToken?} in its hello, checks it against the closed list
    ///      below, seals GitHub's token (DPAPI, like the backup token) and leaves config\roles-request.json. It answers nothing yet.
    ///   2. the task "GOLD FLOW Server updater" (SYSTEM, every 30 minutes) finds the request, deletes it (one try only), checks it again,
    ///      and runs the setup's own apply step with the saved choice, the roles changed and the Hashavshevet service left as it is.
    ///      It writes config\roles-result.json.
    ///   3. the service sends that result to the site (command-result) and deletes it. The hello's roles show what now runs.
    /// Never "erp" (its Windows account's password is typed on the computer) or "supplier-print"; "ci" only where the profile names it.
    /// </summary>
    public static class RolesRequest
    {
        public const string Verb = "set-roles";
        /// <summary>the site's SITE_SWITCHABLE_ROLES (src/lib/mes/rules/gold-server.ts): the same closed list</summary>
        public static readonly string[] Switchable = { "main", "print", "whatsapp", "attendance", "kiosk", "ci" };
        /// <summary>
        /// the setup's ticks the site may set too (the owner 16.12, "תוכנת השרת היא גיבוי אמיתי": a backup server is a full install, set from
        /// the site): the time source, the offline copy, the files mirror live, the backup copy live. The site's SITE_TICKS, the same list
        /// </summary>
        public static readonly string[] Ticks = { "time", "offline-copy", "files", "backup" };

        public static string RequestFile(HostOptions o) { return Path.Combine(o.ConfigDir, "roles-request.json"); }
        public static string ResultFile(HostOptions o) { return Path.Combine(o.ConfigDir, "roles-result.json"); }
        public static string TokenFile(HostOptions o) { return Path.Combine(o.DataDir, "secrets", "ci-request.bin"); }
        /// <summary>the updater is applying a request: {id, at}. Left behind only when its run was ended before the result (16.12)</summary>
        public static string RunningFile(HostOptions o) { return Path.Combine(o.ConfigDir, "roles-running.json"); }
        /// <summary>longer than the updater task may run (90 minutes): a marker this old belongs to a run that was ended</summary>
        public static readonly TimeSpan RunningGiveUp = TimeSpan.FromMinutes(100);

        public sealed class Request
        {
            public string Id;
            public List<string> On = new List<string>();
            public List<string> Off = new List<string>();
            public List<string> TickOn = new List<string>();
            public List<string> TickOff = new List<string>();
        }

        public static List<string> List(string csv)
        {
            return (csv ?? "").Split(',').Select(x => x.Trim()).Where(x => x.Length > 0).ToList();
        }

        /// <summary>null = the change may be made on this computer; else why not (an English line for the log and the site)</summary>
        public static string Check(Request r, string kind, string profile, bool hasToken)
        {
            if (r == null || string.IsNullOrEmpty(r.Id) || r.Id.Length > 60) return "no request id";
            if (kind != "plant") return "roles are switched from the site only on a plant computer";
            if (r.On.Count == 0 && r.Off.Count == 0 && r.TickOn.Count == 0 && r.TickOff.Count == 0) return "nothing to change";
            var all = r.On.Concat(r.Off).ToList();
            if (all.Distinct().Count() != all.Count) return "a role is both on and off";
            var ticks = r.TickOn.Concat(r.TickOff).ToList();
            if (ticks.Distinct().Count() != ticks.Count) return "a tick is both on and off";
            foreach (var t in ticks) if (!Ticks.Contains(t)) return t + " is not a setup tick the site may set";
            foreach (var id in all)
            {
                if (!Switchable.Contains(id)) return id + " can't be switched from the site";
                if (!RolePlan.Shown(Catalog.Role(id), kind, profile)) return id + " is not offered on this computer";
            }
            if (r.On.Contains("ci") && !hasToken) return "the CI runner needs GitHub's registration token";
            return null;
        }

        /// <summary>the roles after the change: the current ones less "off", then "on" added (no role twice)</summary>
        public static List<string> Roles(IEnumerable<string> current, Request r)
        {
            var next = (current ?? Enumerable.Empty<string>()).Where(x => !r.Off.Contains(x)).ToList();
            foreach (var x in r.On) if (!next.Contains(x)) next.Add(x);
            return next;
        }

        /// <summary>the setup's ticks after the change (the roles already changed: a tick whose role is gone has no effect, as in the setup)</summary>
        public static void ApplyTicks(SetupChoice c, Request r)
        {
            Func<string, bool, bool> v = (name, was) => r.TickOn.Contains(name) ? true : r.TickOff.Contains(name) ? false : was;
            c.TimeSource = v("time", c.TimeSource);
            c.OfflineCopy = v("offline-copy", c.OfflineCopy);
            c.FilesLive = v("files", c.FilesLive);
            c.BackupLive = v("backup", c.BackupLive);
        }

        /// <summary>
        /// The service's side (step 1): null = queued (the result comes later); else the reason, to answer the site at once.
        /// The token is sealed for this computer and never written as it is.
        /// </summary>
        public static string Queue(HostOptions o, ISecretBox box, Dictionary<string, object> args, DateTimeOffset at)
        {
            var r = new Request { Id = Json.Str(args, "id"), On = List(Json.Str(args, "on")), Off = List(Json.Str(args, "off")), TickOn = List(Json.Str(args, "tickOn")), TickOff = List(Json.Str(args, "tickOff")) };
            var token = (Json.Str(args, "ciToken") ?? "").Trim();
            if (token.Length > 0 && !CiRunner.ValidToken(token)) return "GitHub's registration token does not look like one";
            if (token.Length > 0 && !r.On.Contains("ci")) return "a token was sent without the CI role";
            var server = SetupRun.SavedServer(o);
            var why = Check(r, Json.Str(server, "kind"), Json.Str(server, "profile"), token.Length > 0);
            if (why != null) return why;
            if (!SetupRun.Done(o)) return "this computer's setup was never finished: run it once on the computer";
            if (File.Exists(RequestFile(o))) return "an earlier role change is still waiting for the updater";
            var f = TokenFile(o);
            if (token.Length > 0)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(f));
                File.WriteAllBytes(f, box.Protect(Encoding.UTF8.GetBytes(token)));
            }
            else if (File.Exists(f)) File.Delete(f);
            ConfigFile.Write(RequestFile(o), "{\"id\":" + Json.Quote(r.Id) + ",\"on\":" + Json.Array(r.On) + ",\"off\":" + Json.Array(r.Off) +
                ",\"tickOn\":" + Json.Array(r.TickOn) + ",\"tickOff\":" + Json.Array(r.TickOff) + ",\"at\":" + Json.Quote(at.ToString("o")) + "}\n");
            return null;
        }

        /// <summary>
        /// The updater's side (step 2, SYSTEM): false when there is no request. The request and the sealed token are deleted before
        /// anything runs, so a change that fails is never tried again by itself. apply = SetupRun.Apply with keepErp (the tests swap it).
        /// </summary>
        public static bool RunPending(HostOptions o, ISecretBox box, PairResult pair, Action<SetupChoice, PairResult, Action<string>> apply)
        {
            var file = RequestFile(o);
            if (!File.Exists(file)) return false;
            Request r = null;
            string token = null;
            try
            {
                var d = Json.ParseObject(ConfigFile.Read(file));
                r = new Request { Id = Json.Str(d, "id"), On = Json.Strings(d, "on"), Off = Json.Strings(d, "off"), TickOn = Json.Strings(d, "tickOn"), TickOff = Json.Strings(d, "tickOff") };
            }
            catch (Exception) { }
            finally { File.Delete(file); }
            var tf = TokenFile(o);
            try { if (File.Exists(tf)) token = Encoding.UTF8.GetString(box.Unprotect(File.ReadAllBytes(tf))); }
            catch (Exception) { token = null; }
            finally { if (File.Exists(tf)) File.Delete(tf); }
            if (r == null || string.IsNullOrEmpty(r.Id)) return true;
            var lines = new List<string>();
            var ok = false;
            var saved = SetupRun.Saved(o);
            var why = pair == null ? "this computer's connection to the site was not found (server.json or its device key)"
                : saved == null ? "this computer's setup was never finished"
                : Check(r, pair.Kind, pair.Profile, token != null && CiRunner.ValidToken(token));
            List<string> roles = null;
            // the marker says a change is being applied; the result replaces it. If this run is ended first (the task's time limit, a
            // restart), the service finds the marker and reports that instead of leaving the site waiting (16.12: no result ever came)
            WriteFresh(RunningFile(o), "{\"id\":" + Json.Quote(r.Id) + ",\"at\":" + Json.Quote(DateTimeOffset.UtcNow.ToString("o")) + "}\n");
            if (why == null)
            {
                var c = new SetupChoice();
                SetupRun.FillFromSaved(c, saved, o);
                c.Lang = T.NormalizeLang(Json.Str(saved, "lang")) ?? "he";
                T.Lang = c.Lang;
                c.Site = Json.Str(SetupRun.SavedServer(o), "site") ?? c.Site;
                roles = Roles(c.Roles, r);
                c.Roles = roles;
                c.CiToken = r.On.Contains("ci") ? token : null;
                // the backup copy live needs no token on this computer (0.28.4): with none sealed it copies through the paired site
                ApplyTicks(c, r);
                if (string.IsNullOrEmpty(c.DataDir) && RolePlan.KeepsData(roles)) why = "the main server role needs a data folder: tick it once in the setup on the computer";
                else
                {
                    try
                    {
                        apply(c, pair, l => { if (!string.IsNullOrEmpty(l)) lines.Add(l); });
                        ok = true;
                    }
                    catch (Exception e) { why = e.GetBaseException().Message; }
                }
            }
            token = null;
            var tail = lines.Skip(Math.Max(0, lines.Count - 20)).ToList();
            WriteFresh(ResultFile(o), "{\"id\":" + Json.Quote(r.Id) + ",\"ok\":" + (ok ? "true" : "false") +
                ",\"result\":{\"roles\":" + (roles != null && ok ? Json.Array(roles) : "null") + (why != null ? ",\"error\":" + Json.Quote(why) : "") +
                ",\"lines\":" + Json.Array(tail.Select(CiRunner.Redact)) + "}}\n");
            try { File.Delete(RunningFile(o)); } catch (Exception) { }
            return true;
        }

        /// <summary>The service's side (step 3): the result to send, or null when there is none. DropResult once the site has it.</summary>
        public static Tuple<string, bool, string> PeekResult(HostOptions o) { string p; return PeekResult(o, DateTimeOffset.UtcNow, out p); }

        public static Tuple<string, bool, string> PeekResult(HostOptions o, DateTimeOffset now) { string p; return PeekResult(o, now, out p); }

        /// <summary>
        /// problem: why a result that is there could not be read (15.12 on GOLD SERVER the updater said "applied" and the site never got
        /// a result; the hello now carries this line, so the reason shows without the computer). The marker's id then reports the failure.
        /// </summary>
        public static Tuple<string, bool, string> PeekResult(HostOptions o, DateTimeOffset now, out string problem)
        {
            problem = null;
            var f = ResultFile(o);
            if (!File.Exists(f)) return Interrupted(o, now);
            try
            {
                var d = Json.ParseObject(ConfigFile.Read(f));
                var id = Json.Str(d, "id");
                object okv;
                var ok = d.TryGetValue("ok", out okv) && okv is bool && (bool)okv;
                var result = Json.Obj(d, "result");
                if (id == null) { DropResult(o); return null; }
                return Tuple.Create(id, ok, result != null ? Json.Write(result) : "{}");
            }
            catch (Exception e)
            {
                problem = "the result could not be read: " + e.GetBaseException().Message;
                try { File.Delete(f); } catch (Exception d) { problem += "; nor deleted: " + d.GetBaseException().Message; }
                var id = MarkerId(o);
                return id == null ? null : Tuple.Create(id, false, "{\"error\":" + Json.Quote(problem) + ",\"setup\":" + Json.Array(CiRunner.SetupTail(CiRunner.DefaultRoot)) + "}");
            }
        }

        static string MarkerId(HostOptions o)
        {
            try { return File.Exists(RunningFile(o)) ? Json.Str(Json.ParseObject(ConfigFile.Read(RunningFile(o))), "id") : null; }
            catch (Exception) { return null; }
        }

        public static void DropResult(HostOptions o)
        {
            try { File.Delete(ResultFile(o)); } catch (Exception) { }
            if (!File.Exists(ResultFile(o))) try { File.Delete(RunningFile(o)); } catch (Exception) { }
        }

        /// <summary>a marker with no result, older than the updater may run: that run was ended. Its failure, to send like a result</summary>
        static Tuple<string, bool, string> Interrupted(HostOptions o, DateTimeOffset now)
        {
            var m = RunningFile(o);
            if (!File.Exists(m)) return null;
            try
            {
                var d = Json.ParseObject(ConfigFile.Read(m));
                var id = Json.Str(d, "id");
                DateTimeOffset at;
                if (id == null || !DateTimeOffset.TryParse(Json.Str(d, "at"), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out at)) { File.Delete(m); return null; }
                if (now - at < RunningGiveUp) return null;
                return Tuple.Create(id, false, "{\"error\":" + Json.Quote("the updater was ended before it finished the change (a restart, or the task's time limit); the CI runner's own log: " + CiRunner.SetupLogFile(CiRunner.DefaultRoot)) +
                    ",\"setup\":" + Json.Array(CiRunner.SetupTail(CiRunner.DefaultRoot)) + "}");
            }
            catch (Exception) { try { File.Delete(m); } catch (Exception) { } return null; }
        }

        /// <summary>
        /// SYSTEM writes into a folder the service may write too: whatever is at the path (a file, or a link the service left) is
        /// removed first, and the file is made new (CreateNew), so the write never follows something planted there.
        /// </summary>
        static void WriteFresh(string path, string text)
        {
            var dir = new DirectoryInfo(Path.GetDirectoryName(path));
            if ((dir.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException(dir.FullName + " is a link: nothing is written there");
            if (File.Exists(path) || Directory.Exists(path)) File.Delete(path);
            using (var fs = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                var b = ConfigFile.Utf8NoBom.GetBytes(text);
                fs.Write(b, 0, b.Length);
            }
        }
    }
}
